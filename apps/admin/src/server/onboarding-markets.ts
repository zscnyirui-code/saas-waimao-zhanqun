// Slice 1（A3-01 / A3-02 / C5-01）：开通向导目标市场（ISO-2）与站点语言（BCP-47 SITE_LOCALES）持久化与跨会话读回。
// 严格在 DB_ENTRY=admin（app_user）成员事务内执行：
//   - 更新/创建本租户 site（仅写 default_locale, locales, settings 授权列，保持 site_settings_shape 一致性约束）；
//   - 更新 onboarding_session.target_markets、site_locales、step_data.MARKETS，并将进度推进到 MATERIALS；
//   - 追加只增不改的 onboarding_event（STEP_COMPLETED MARKETS / STEP_ENTERED MATERIALS）。
import { AppError, isSiteLocale, OPEN_SITE_LOCALES, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { isValidUuid } from '@/server/api-http'
import type { AdminSession } from '@/server/session'

const ISO_MARKET_RE = /^[A-Z]{2}$/

export const saveOnboardingMarketsSchema = z.strictObject({
  sessionId: z.string().refine(isValidUuid),
  targetMarkets: z.array(z.string().regex(ISO_MARKET_RE)).min(1).max(20),
  siteLocales: z
    .array(z.string().refine((v): v is SiteLocale => isSiteLocale(v)))
    .min(1)
    .max(20),
  defaultLocale: z.string().refine((v): v is SiteLocale => isSiteLocale(v)),
})

export interface OnboardingMarketsSessionState {
  readonly id: string
  readonly status: 'IN_PROGRESS' | 'COMPLETED'
  readonly currentStep: string
  readonly completedSteps: readonly string[]
  readonly industryCode: string | null
  readonly industryPackVersion: string | null
  readonly businessType: string | null
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
  readonly defaultLocale: string
}

function dedupe<T>(items: readonly T[]): T[] {
  const seen = new Set<T>()
  const out: T[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export async function readOnboardingMarkets(db: Db, session: AdminSession): Promise<{ readonly session: OnboardingMarketsSessionState | null }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const memberRes = await tx.query<{ allowed: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
         WHERE m.tenant_id = app_tenant_id()
           AND m.user_id = app_user_id()
           AND m.status = 'ACTIVE'
           AND t.status IN ('ONBOARDING', 'ACTIVE')
       ) AND app_member_can(app_tenant_id(), 'fact.manage', 'read') AS allowed`,
    )
    if (!memberRes.rows[0]?.allowed) {
      throw new AppError('forbidden', 'insufficient permission to read onboarding session')
    }

    const rowRes = await tx.query<{
      id: string
      status: 'IN_PROGRESS' | 'COMPLETED'
      current_step: string
      completed_steps: string[]
      industry_pack: string | null
      industry_pack_version: string | null
      business_type: string | null
      target_markets: string[]
      site_locales: string[]
      step_default_locale: string | null
      site_default_locale: string | null
    }>(
      `SELECT s.id,
              s.status,
              s.current_step,
              s.completed_steps,
              s.industry_pack,
              s.industry_pack_version,
              s.step_data #>> '{INDUSTRY,businessType}' AS business_type,
              s.target_markets,
              s.site_locales,
              s.step_data #>> '{MARKETS,defaultLocale}' AS step_default_locale,
              st.default_locale AS site_default_locale
         FROM onboarding_session s
         LEFT JOIN site st ON st.tenant_id = s.tenant_id
        WHERE s.tenant_id = app_tenant_id()`,
    )
    const row = rowRes.rows[0]
    if (!row) return { session: null }

    const defaultLocale = row.site_default_locale ?? row.step_default_locale ?? row.site_locales[0] ?? 'en'
    return {
      session: {
        id: row.id,
        status: row.status,
        currentStep: row.current_step,
        completedSteps: row.completed_steps,
        industryCode: row.industry_pack,
        industryPackVersion: row.industry_pack_version,
        businessType: row.business_type,
        targetMarkets: row.target_markets,
        siteLocales: row.site_locales,
        defaultLocale,
      },
    }
  })
}

export async function saveOnboardingMarkets(
  db: Db,
  session: AdminSession,
  rawInput: z.infer<typeof saveOnboardingMarketsSchema>,
): Promise<{ readonly changed: boolean; readonly session: OnboardingMarketsSessionState }> {
  const targetMarkets = dedupe(rawInput.targetMarkets)
  const siteLocales = dedupe(rawInput.siteLocales)
  if (targetMarkets.length !== rawInput.targetMarkets.length || siteLocales.length !== rawInput.siteLocales.length) {
    throw new AppError('invalid_input', 'duplicate targetMarkets or siteLocales are not allowed')
  }
  if (!siteLocales.includes(rawInput.defaultLocale)) {
    throw new AppError('invalid_input', 'defaultLocale must be included in siteLocales')
  }
  const defaultLocale = rawInput.defaultLocale
  // the default language is what the site is written in; German and Spanish cannot be produced yet
  if (!(OPEN_SITE_LOCALES as readonly string[]).includes(defaultLocale)) {
    throw new AppError('invalid_input', 'the default language must be one the site can be produced in')
  }
  const orderedLocales = [defaultLocale, ...siteLocales.filter((l) => l !== defaultLocale)]

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const tenantRes = await tx.query<{ id: string }>(
      `SELECT id FROM tenant
        WHERE id = app_tenant_id()
          AND app_initiator() = 'MEMBER'
          AND status IN ('ONBOARDING', 'ACTIVE')
        FOR UPDATE`,
    )
    if (!tenantRes.rows[0]) throw new AppError('forbidden', 'tenant unavailable')

    const memberRes = await tx.query(
      `SELECT 1 FROM membership
        WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND status = 'ACTIVE'
        FOR SHARE`,
    )
    if (!memberRes.rows.length) throw new AppError('forbidden', 'active membership required')

    const permRes = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!permRes.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to update onboarding markets')

    const currentRes = await tx.query<{
      id: string
      status: 'IN_PROGRESS' | 'COMPLETED'
      current_step: string
      completed_steps: string[]
      industry_pack: string | null
      industry_pack_version: string | null
      business_type: string | null
      target_markets: string[]
      site_locales: string[]
      step_default_locale: string | null
    }>(
      `SELECT id,
              status,
              current_step,
              completed_steps,
              industry_pack,
              industry_pack_version,
              step_data #>> '{INDUSTRY,businessType}' AS business_type,
              target_markets,
              site_locales,
              step_data #>> '{MARKETS,defaultLocale}' AS step_default_locale
         FROM onboarding_session
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        FOR UPDATE`,
      [rawInput.sessionId],
    )
    const cur = currentRes.rows[0]
    if (!cur) throw new AppError('not_found', 'onboarding session not found')
    if (cur.status !== 'IN_PROGRESS') throw new AppError('conflict', 'onboarding session already completed')
    if (!cur.completed_steps.includes('INDUSTRY') || !cur.industry_pack) {
      throw new AppError('conflict', 'confirm industry before saving target markets and locales')
    }

    const hadMarketsCompleted = cur.completed_steps.includes('MARKETS')
    if (
      hadMarketsCompleted &&
      sameStringArray(cur.target_markets, targetMarkets) &&
      sameStringArray(cur.site_locales, orderedLocales) &&
      cur.step_default_locale === defaultLocale
    ) {
      return {
        changed: false,
        session: {
          id: cur.id,
          status: cur.status,
          currentStep: cur.current_step,
          completedSteps: cur.completed_steps,
          industryCode: cur.industry_pack,
          industryPackVersion: cur.industry_pack_version,
          businessType: cur.business_type,
          targetMarkets: cur.target_markets,
          siteLocales: cur.site_locales,
          defaultLocale,
        },
      }
    }

    // 同步初始化或更新租户主站语言；若 site.settings 已存在，必须同步更新 settings 里的 defaultLocale 与 locales 以满足 site_settings_shape
    await tx.query(
      `INSERT INTO site (tenant_id, default_locale, locales)
       VALUES (app_tenant_id(), $1, $2::text[])
       ON CONFLICT (tenant_id) DO UPDATE
          SET default_locale = EXCLUDED.default_locale,
              locales = EXCLUDED.locales,
              settings = CASE
                WHEN site.settings IS NULL THEN NULL
                ELSE jsonb_set(
                  jsonb_set(site.settings, '{defaultLocale}', to_jsonb(EXCLUDED.default_locale)),
                  '{locales}',
                  to_jsonb(EXCLUDED.locales)
                )
              END`,
      [defaultLocale, orderedLocales],
    )

    const nextStep = cur.current_step === 'INDUSTRY' || cur.current_step === 'MARKETS' ? 'MATERIALS' : cur.current_step
    const nextCompleted = hadMarketsCompleted ? cur.completed_steps : [...cur.completed_steps, 'MARKETS']

    const updatedRes = await tx.query<{
      current_step: string
      completed_steps: string[]
      target_markets: string[]
      site_locales: string[]
    }>(
      `UPDATE onboarding_session
          SET target_markets = $2::text[],
              site_locales = $3::text[],
              step_data = jsonb_set(
                step_data,
                '{MARKETS}',
                coalesce(step_data -> 'MARKETS', '{}'::jsonb) || jsonb_build_object('defaultLocale', $4::text)
              ),
              current_step = $5,
              completed_steps = $6::text[],
              last_activity_at = statement_timestamp()
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid
        RETURNING current_step, completed_steps, target_markets, site_locales`,
      [cur.id, targetMarkets, orderedLocales, defaultLocale, nextStep, nextCompleted],
    )
    const updated = updatedRes.rows[0]
    if (!updated) throw new AppError('conflict', 'failed to update onboarding markets')

    if (!hadMarketsCompleted) {
      await tx.query(
        `INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
         VALUES
           (app_tenant_id(), $1::uuid, app_user_id(), 'STEP_COMPLETED', 'MARKETS'),
           (app_tenant_id(), $1::uuid, app_user_id(), 'STEP_ENTERED', 'MATERIALS')`,
        [cur.id],
      )
    } else {
      await tx.query(
        `INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
         VALUES
           (app_tenant_id(), $1::uuid, app_user_id(), 'STEP_REOPENED', 'MARKETS'),
           (app_tenant_id(), $1::uuid, app_user_id(), 'STEP_COMPLETED', 'MARKETS')`,
        [cur.id],
      )
    }

    return {
      changed: true,
      session: {
        id: cur.id,
        status: cur.status,
        currentStep: updated.current_step,
        completedSteps: updated.completed_steps,
        industryCode: cur.industry_pack,
        industryPackVersion: cur.industry_pack_version,
        businessType: cur.business_type,
        targetMarkets: updated.target_markets,
        siteLocales: updated.site_locales,
        defaultLocale,
      },
    }
  })
}
