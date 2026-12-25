// ADMIN #66: what /onboarding has stored for this workspace, so every step survives a reload.
import { AppError, assertCan, isRole } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { startOrResumeOnboarding } from '@/server/onboarding-session'
import { type ImportSourceRecord, listImportSources } from '@/server/onboarding-sources'
import type { AdminSession } from '@/server/session'

export const WIZARD_THEMES = ['technical', 'architectural', 'catalog'] as const

export const BUSINESS_TYPES = ['oem', 'hybrid', 'brand'] as const
export const saveWizardSchema = z.union([z.strictObject({ theme: z.enum(WIZARD_THEMES) }), z.strictObject({ businessType: z.enum(BUSINESS_TYPES) })])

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
  readonly sources: readonly ImportSourceRecord[]
  readonly pages: readonly string[]
  readonly confirmedFacts: number
  readonly pendingFacts: number
  readonly published?: boolean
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
      }>(
        `SELECT s.id, s.status, s.current_step AS "currentStep", s.completed_steps AS "completedSteps",
                t.industry_pack, s.industry_pack AS saved_pack, p.names, s.step_data #>> '{INDUSTRY,businessType}' AS business_type,
                s.target_markets, s.site_locales,
                s.step_data #>> '{WIZARD,theme}' AS theme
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
    const live = await tx.query('SELECT 1 FROM site WHERE tenant_id = $1 AND current_release_id IS NOT NULL LIMIT 1', [session.tenantId])
    return { row, pages: pages.rows.map((p) => p.route), facts: facts.rows[0], published: live.rows.length > 0 }
  })
  const { row } = stored
  return {
    session: row?.id ? { id: row.id, status: row.status, currentStep: row.currentStep, completedSteps: row.completedSteps } : null,
    industryCode: row?.industry_pack ?? null,
    industrySaved: Boolean(row?.saved_pack),
    industryName: row?.names ?? null,
    businessType: row?.business_type ?? null,
    targetMarkets: row?.target_markets ?? [],
    siteLocales: row?.site_locales ?? [],
    theme: row?.theme ?? null,
    sources: await listImportSources(db, session),
    pages: stored.pages,
    confirmedFacts: stored.facts?.confirmed ?? 0,
    pendingFacts: stored.facts?.pending ?? 0,
    published: stored.published,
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

/**
 * Remembers the chosen style, or the business type when sign-up already set the industry pack (the confirmation
 * route refuses a pinned workspace). Creates the progress record on first use.
 */
export async function saveWizardState(db: Db, session: AdminSession, input: z.infer<typeof saveWizardSchema>): Promise<void> {
  await startOrResumeOnboarding(db, session)
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    if ('theme' in input) {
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
              current_step = 'MARKETS', completed_steps = ARRAY['INDUSTRY'], last_activity_at = statement_timestamp()
         FROM tenant t
        WHERE t.id = s.tenant_id AND s.tenant_id = $1 AND t.industry_pack IS NOT NULL
          AND s.industry_pack IS NULL AND s.current_step = 'INDUSTRY' AND cardinality(s.completed_steps) = 0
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
