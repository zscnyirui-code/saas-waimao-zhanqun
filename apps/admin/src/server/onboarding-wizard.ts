// ADMIN #66: what /onboarding has stored for this workspace, so every step survives a reload.
import { AppError, assertCan, isRole } from '@platform/core'
import { INDUSTRY_NAMES, parseIndustry } from '@platform/core/industries'
import type { Db } from '@platform/db'
import { BUILTIN_DEMOS } from '@platform/renderer/builtin-demos'
import { z } from 'zod'
import { startOrResumeOnboarding } from '@/server/onboarding-session'
import { type ImportSourceRecord, listImportSources } from '@/server/onboarding-sources'
import type { AdminSession } from '@/server/session'

export const WIZARD_THEMES = ['technical', 'architectural', 'catalog'] as const

export const BUSINESS_TYPES = ['oem', 'hybrid', 'brand'] as const
export const saveWizardSchema = z.union([
  z.strictObject({ theme: z.enum(WIZARD_THEMES) }),
  z.strictObject({ demoId: z.string().refine((id) => BUILTIN_DEMOS.some((demo) => demo.id === id), 'unknown design') }),
  z.strictObject({ businessType: z.enum(BUSINESS_TYPES) }),
])

export interface SavedWizardState {
  readonly session: {
    readonly id: string
    readonly status: 'IN_PROGRESS' | 'COMPLETED'
    readonly currentStep: string
    readonly completedSteps: readonly string[]
  } | null
  /** the pack on the workspace; sign-up already sets one */
  readonly industryCode: string | null
  /** false while the progress record has not taken over that pack */
  readonly industrySaved: boolean
  readonly industryName: { readonly en: string; readonly 'zh-CN': string } | null
  readonly businessType: string | null
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
  readonly theme: (typeof WIZARD_THEMES)[number] | null
  /** the demo design chosen instead of a plain style */
  readonly demoId?: string | null
  /** the site has a saved style already, so no design is chosen for the merchant */
  readonly hasStyle?: boolean
  /** colours the merchant saved for the site; a theme choice keeps them */
  readonly ownColors?: Readonly<Record<string, string>> | null
  readonly sources: readonly ImportSourceRecord[]
  readonly pages: readonly string[]
  readonly confirmedFacts: number
  readonly pendingFacts: number
  readonly published?: boolean
  /** Business verification passed (T1 or higher) */
  readonly verified?: boolean
  /** A3-03: what the minimum materials are checked against */
  readonly materials: { readonly photoProducts: number; readonly contact: boolean }
  /** A3-11: launch tasks the stored records show as done */
  readonly doneTasks: readonly ('kyb' | 'domain' | 'social' | 'payment' | 'products' | 'team')[]
}

/** Fact ledger totals shown on the capture step; an upload adds to them. */
export async function readFactCounts(db: Db, session: AdminSession): Promise<{ readonly confirmed: number; readonly pending: number }> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ confirmed: number; pending: number }>(
      `SELECT count(*) FILTER (WHERE status = 'CONFIRMED')::int AS confirmed, count(*) FILTER (WHERE status = 'DRAFT')::int AS pending
         FROM fact WHERE tenant_id = $1`,
      [session.tenantId],
    )
    return res.rows[0] ?? { confirmed: 0, pending: 0 }
  })
}

export async function readWizardState(db: Db, session: AdminSession): Promise<SavedWizardState> {
  const stored = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [
      session.tenantId,
      session.userId,
    ])
    const role = member.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', 'active membership required')
    assertCan({ role }, 'fact.manage', 'read')

    const row = (
      await tx.query<{
        id: string
        status: 'IN_PROGRESS' | 'COMPLETED'
        currentStep: string
        completedSteps: string[]
        industry_pack: string | null
        saved_pack: string | null
        names: SavedWizardState['industryName']
        business_type: string | null
        target_markets: string[]
        site_locales: string[]
        theme: SavedWizardState['theme']
        demo_id: string | null
        has_style: boolean | null
        trade_changed: string | null
        own_colors: Record<string, string> | null
        trust_level: string
      }>(
        `SELECT s.id, s.status, s.current_step AS "currentStep", s.completed_steps AS "completedSteps",
                t.industry_pack, t.trust_level, s.industry_pack AS saved_pack, p.names, s.step_data #>> '{INDUSTRY,businessType}' AS business_type,
                s.target_markets, s.site_locales,
                s.step_data #>> '{WIZARD,theme}' AS theme, s.step_data #>> '{WIZARD,demoId}' AS demo_id,
                s.step_data #>> '{WIZARD,tradeChanged}' AS trade_changed,
                (SELECT w.settings #>> '{theme,id}' IS NOT NULL FROM site w WHERE w.tenant_id = t.id ORDER BY w.created_at LIMIT 1) AS has_style,
                (SELECT w.settings #> '{theme,overrides,color}' FROM site w WHERE w.tenant_id = t.id ORDER BY w.created_at LIMIT 1) AS own_colors
           FROM tenant t
           LEFT JOIN onboarding_session s ON s.tenant_id = t.id
           LEFT JOIN industry_pack p ON p.code = t.industry_pack
          WHERE t.id = $1`,
        [session.tenantId],
      )
    ).rows[0]
    const pages = await tx.query<{ route: string }>('SELECT route FROM page WHERE tenant_id = $1 ORDER BY route LIMIT 50', [session.tenantId])
    const facts = await tx.query<{ confirmed: number; pending: number }>(
      `SELECT count(*) FILTER (WHERE status = 'CONFIRMED')::int AS confirmed, count(*) FILTER (WHERE status = 'DRAFT')::int AS pending
         FROM fact WHERE tenant_id = $1`,
      [session.tenantId],
    )
    const launch = (
      await tx.query<{
        photo_products: number
        contact: boolean
        kyb: boolean
        domain: boolean
        social: boolean
        payment: boolean
        products: boolean
        team: boolean
      }>(
        `SELECT (SELECT count(*)::int FROM product p WHERE p.tenant_id = $1 AND p.status <> 'DISCONTINUED' AND EXISTS (
                   SELECT 1 FROM product_asset pa JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
                    WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id AND pa.role IN ('MAIN', 'GALLERY')
                      AND a.kind = 'IMAGE' AND a.origin = 'UPLOADED')) AS photo_products,
                (EXISTS (SELECT 1 FROM company_profile c WHERE c.tenant_id = $1
                          AND (c.contacts #>> '{email,public}' = 'true' OR c.contacts #>> '{phone,public}' = 'true'))
                  OR EXISTS (SELECT 1 FROM fact f WHERE f.tenant_id = $1 AND f.subject_type = 'COMPANY' AND f.status = 'CONFIRMED'
                              AND lower(f.attribute_key) IN ('contact_email', 'contact_phone', 'contact_info', 'email', 'phone', 'whatsapp')
                              AND btrim(f.value ->> 'text') <> '' AND (f.valid_until IS NULL OR f.valid_until >= current_date))) AS contact,
                EXISTS (SELECT 1 FROM kyb_case WHERE tenant_id = $1 AND status = 'APPROVED') AS kyb,
                EXISTS (SELECT 1 FROM site_domain WHERE tenant_id = $1 AND status = 'ACTIVE') AS domain,
                EXISTS (SELECT 1 FROM social_account WHERE tenant_id = $1 AND status IN ('ACTIVE', 'EXPIRING')) AS social,
                (EXISTS (SELECT 1 FROM psp_connection WHERE tenant_id = $1 AND status = 'ACTIVE' AND mode = 'LIVE')
                  OR EXISTS (SELECT 1 FROM payout_account WHERE tenant_id = $1 AND status = 'ACTIVE')) AS payment,
                (SELECT count(*) > 3 FROM product WHERE tenant_id = $1 AND status <> 'DISCONTINUED') AS products,
                (SELECT count(*) > 1 FROM membership WHERE tenant_id = $1 AND status = 'ACTIVE') AS team`,
        [session.tenantId],
      )
    ).rows[0]
    const live = await tx.query('SELECT 1 FROM site WHERE tenant_id = $1 AND current_release_id IS NOT NULL LIMIT 1', [session.tenantId])
    return { row, pages: pages.rows.map((p) => p.route), facts: facts.rows[0], launch, published: live.rows.length > 0 }
  })
  const { row } = stored
  const trade = parseIndustry(row?.industry_pack)
  return {
    session: row?.id ? { id: row.id, status: row.status, currentStep: row.currentStep, completedSteps: row.completedSteps } : null,
    industryCode: row?.industry_pack ?? null,
    industrySaved: Boolean(row?.saved_pack),
    industryName: trade ? INDUSTRY_NAMES[trade] : (row?.names ?? null),
    businessType: row?.business_type ?? null,
    targetMarkets: row?.target_markets ?? [],
    siteLocales: row?.site_locales ?? [],
    theme: row?.theme ?? null,
    demoId: row?.demo_id ?? null,
    // a style left from before the trade was changed is not a choice for this one
    hasStyle: row?.has_style === true && row.trade_changed === null,
    ownColors: row?.own_colors ?? null,
    sources: await listImportSources(db, session),
    pages: stored.pages,
    confirmedFacts: stored.facts?.confirmed ?? 0,
    pendingFacts: stored.facts?.pending ?? 0,
    published: stored.published,
    verified: row !== undefined && row.trust_level !== 'T0',
    materials: { photoProducts: stored.launch?.photo_products ?? 0, contact: stored.launch?.contact ?? false },
    doneTasks: (['kyb', 'domain', 'social', 'payment', 'products', 'team'] as const).filter((key) => stored.launch?.[key]),
  }
}

/** The style last chosen in the wizard or on the estimate page. */
export async function readSavedWizardTheme(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ theme: string | null }>(`SELECT step_data #>> '{WIZARD,theme}' AS theme FROM onboarding_session WHERE tenant_id = $1`, [
      session.tenantId,
    ])
    return res.rows[0]?.theme ?? null
  })
}

/** The demo design chosen instead of a style, if one is saved */
export async function readSavedWizardDesign(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ demoId: string | null }>(
      `SELECT step_data #>> '{WIZARD,demoId}' AS "demoId" FROM onboarding_session WHERE tenant_id = $1`,
      [session.tenantId],
    )
    return res.rows[0]?.demoId ?? null
  })
}

/**
 * Remembers the chosen style, or the business type when sign-up already set the industry pack (the confirmation
 * route refuses a pinned workspace). Creates the progress record on first use.
 */
export async function saveWizardState(db: Db, session: AdminSession, input: z.infer<typeof saveWizardSchema>): Promise<void> {
  await startOrResumeOnboarding(db, session)
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if ('theme' in input || 'demoId' in input) {
      await tx.query(
        `UPDATE onboarding_session
            SET step_data = jsonb_set(step_data, '{WIZARD}', $2::jsonb), last_activity_at = statement_timestamp()
          WHERE tenant_id = $1`,
        [session.tenantId, JSON.stringify(input)],
      )
      return
    }
    const adopted = await tx.query<{ id: string }>(
      `UPDATE onboarding_session s
          SET industry_pack = t.industry_pack, industry_pack_version = t.industry_pack_version,
              step_data = jsonb_set(s.step_data, '{INDUSTRY}', $2::jsonb),
              current_step = 'MARKETS', completed_steps = ARRAY['INDUSTRY'] || s.completed_steps, last_activity_at = statement_timestamp()
         FROM tenant t
        WHERE t.id = s.tenant_id AND s.tenant_id = $1 AND t.industry_pack IS NOT NULL
          AND s.industry_pack IS NULL AND s.current_step = 'INDUSTRY' AND s.completed_steps <@ ARRAY['STYLE','PREVIEW']
        RETURNING s.id`,
      [session.tenantId, JSON.stringify(input)],
    )
    if (!adopted.rows[0]) throw new AppError('conflict', 'the industry step is already saved')
    await tx.query(
      `INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
       VALUES ($1, $2, $3, 'STEP_COMPLETED', 'INDUSTRY'), ($1, $2, $3, 'STEP_ENTERED', 'MARKETS')`,
      [session.tenantId, adopted.rows[0].id, session.userId],
    )
  })
}
