// A3-01 / B6: the owner may move the workspace to another industry pack while nothing has been built on the first one.
import { AppError } from '@platform/core'
import { SIGNUP_INDUSTRIES } from '@platform/core/industries'
import type { Db, Tx } from '@platform/db'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import type { AdminSession } from '@/server/session'

/** Every trade of sign-up: each has templates, demos and product fields of its own. Migration 1452 accepts the same ten. */
export const OFFERED_INDUSTRY_PACKS = SIGNUP_INDUSTRIES

/** The code of a workspace's industry in `@platform/industry-packs`; the two differ for small appliances. */
export const registryPackCode = (industryPack: string) => (industryPack === 'small_appliance' ? 'appliance' : industryPack)

export type IndustryBlocker = 'product' | 'fact' | 'site'

export interface IndustryPackChoiceState {
  readonly current: string
  readonly options: readonly { readonly code: string; readonly names: { readonly en: string; readonly 'zh-CN': string } }[]
  readonly isOwner: boolean
  /** what already rests on the current pack; any entry fixes it */
  readonly blockers: readonly IndustryBlocker[]
}

async function memberRole(tx: Tx, session: AdminSession): Promise<string> {
  const res = await tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'`, [
    session.tenantId,
    session.userId,
  ])
  const role = res.rows[0]?.role
  if (!role) throw new AppError('forbidden', 'active membership required')
  return role
}

async function blockersOf(tx: Tx, tenantId: string): Promise<IndustryBlocker[]> {
  const res = await tx.query<Record<IndustryBlocker, boolean>>(
    `SELECT EXISTS (SELECT 1 FROM product WHERE tenant_id = $1::uuid) AS product,
            EXISTS (SELECT 1 FROM fact WHERE tenant_id = $1::uuid AND status NOT IN ('DRAFT', 'REJECTED')) AS fact,
            EXISTS (SELECT 1 FROM site_release WHERE tenant_id = $1::uuid AND status <> 'FAILED') AS site`,
    [tenantId],
  )
  return (['product', 'fact', 'site'] as const).filter((key) => res.rows[0]?.[key])
}

export async function readIndustryPackChoice(db: Db, session: AdminSession): Promise<IndustryPackChoiceState | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await memberRole(tx, session)
    const current = (await tx.query<{ industry_pack: string | null }>('SELECT industry_pack FROM tenant WHERE id = $1::uuid', [session.tenantId])).rows[0]
      ?.industry_pack
    if (!current) return null
    const options = await tx.query<IndustryPackChoiceState['options'][number]>(
      `SELECT p.code, p.names FROM industry_pack p
        WHERE p.code = ANY($1::text[]) AND p.enabled
          AND EXISTS (SELECT 1 FROM pack_version v WHERE v.pack_id = p.id AND v.status = 'PUBLISHED')
        ORDER BY p.code`,
      [[...OFFERED_INDUSTRY_PACKS]],
    )
    return { current, options: options.rows, isOwner: role === 'OWNER', blockers: await blockersOf(tx, session.tenantId) }
  })
}

/** Moves the workspace to another pack in one transaction, with everything copied from the old pack. */
export async function changeIndustryPack(db: Db, session: AdminSession, code: string): Promise<{ changed: boolean }> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    // the tenant row is where pack binding is serialised, as in the first confirmation
    const tenant = (
      await tx.query<{ industry_pack: string | null; industry_pack_version: string | null }>(
        `SELECT industry_pack, industry_pack_version FROM tenant WHERE id = app_tenant_id() AND status IN ('ONBOARDING', 'ACTIVE') FOR UPDATE`,
      )
    ).rows[0]
    if (!tenant) throw new AppError('forbidden', 'workspace is not available')
    if ((await memberRole(tx, session)) !== 'OWNER') throw new AppError('forbidden', 'only the owner can change the industry')
    if (!(OFFERED_INDUSTRY_PACKS as readonly string[]).includes(code)) throw new AppError('validation_failed', 'unknown industry')
    if (tenant.industry_pack === code) return { changed: false }
    if ((await blockersOf(tx, session.tenantId)).length > 0) throw new AppError('conflict', 'the industry is fixed once the workspace has content')

    const version = (
      await tx.query<{ version: string }>(
        `SELECT v.version FROM industry_pack p JOIN pack_version v ON v.pack_id = p.id
          WHERE p.code = $1 AND p.enabled AND v.status = 'PUBLISHED'
          ORDER BY v.published_at DESC, v.version COLLATE "C" DESC LIMIT 1`,
        [code],
      )
    ).rows[0]?.version
    if (!version) throw new AppError('precondition_failed', 'that industry has no published version')

    // categories, attributes and rules are read through this binding; what was copied out of the old pack goes with it
    await tx.query('UPDATE tenant SET industry_pack = $1, industry_pack_version = $2 WHERE id = app_tenant_id()', [code, version])
    await tx.query(
      `UPDATE onboarding_session SET industry_pack = $1, industry_pack_version = $2, last_activity_at = statement_timestamp()
        WHERE tenant_id = app_tenant_id() AND industry_pack IS NOT NULL`,
      [code, version],
    )
    await tx.query('DELETE FROM product_category WHERE tenant_id = app_tenant_id() AND pack_category_code IS NOT NULL')
    await tx.query(`DELETE FROM glossary_term WHERE tenant_id = app_tenant_id() AND origin = 'PACK_SEED'`)
    // what was chosen in the wizard belonged to the old industry; the mark needs a progress record, also for a shop that
    // never opened the setup (another request may be making it: the insert then waits and does nothing)
    const made = await tx.query<{ id: string }>(
      `INSERT INTO onboarding_session (tenant_id, started_by) VALUES (app_tenant_id(), $1::uuid) ON CONFLICT (tenant_id) DO NOTHING RETURNING id`,
      [session.userId],
    )
    if (made.rows[0]) {
      await tx.query(
        `INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step) VALUES (app_tenant_id(), $1::uuid, $2::uuid, 'STEP_ENTERED', 'INDUSTRY')`,
        [made.rows[0].id, session.userId],
      )
    }
    await tx.query(
      `UPDATE onboarding_session SET step_data = jsonb_set(step_data, '{WIZARD}', '{"tradeChanged": true}'::jsonb) WHERE tenant_id = app_tenant_id()`,
    )
    // and so did its draft: the style and preview steps are to be done again
    await tx.query(
      `WITH before AS (SELECT id, completed_steps FROM onboarding_session
                        WHERE tenant_id = app_tenant_id() AND status = 'IN_PROGRESS' FOR UPDATE),
            reopened AS (
              UPDATE onboarding_session s SET completed_steps = array_remove(array_remove(s.completed_steps, 'STYLE'), 'PREVIEW')
                FROM before WHERE s.id = before.id)
       INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
       SELECT app_tenant_id(), before.id, $1::uuid, 'STEP_REOPENED', done.step
         FROM before, unnest(before.completed_steps) AS done(step) WHERE done.step IN ('STYLE', 'PREVIEW')`,
      [session.userId],
    )
    // a saved style belongs to one industry: move it to the new industry's first style
    const themeId = (await tx.query<{ id: string | null }>(`SELECT settings #>> '{theme,id}' AS id FROM site WHERE tenant_id = app_tenant_id() FOR UPDATE`))
      .rows[0]?.id
    const replacement = ALL_BUILTIN_THEMES.find((t) => t.industry === code)
    if (themeId && replacement && getBuiltinThemeById(themeId)?.industry !== code) {
      // custom colours and fonts were picked against the old style, so they go too
      await tx.query(`UPDATE site SET settings = jsonb_set(settings, '{theme}', $1::jsonb) WHERE tenant_id = app_tenant_id()`, [
        JSON.stringify({ id: replacement.id }),
      ])
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', $1::uuid, 'tenant.industry_pack.changed', 'tenant', app_tenant_id(), $2::jsonb)`,
      [session.userId, JSON.stringify({ from: tenant.industry_pack, fromVersion: tenant.industry_pack_version, to: code, toVersion: version })],
    )
    return { changed: true }
  })
}
