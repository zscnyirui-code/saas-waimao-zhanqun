// /marketing/plans: the workspace's posting plan rules (content_plan_setting, one row per workspace).
import { AppError, can, type Role } from '@platform/core'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export const PLAN_PLATFORMS = ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS'] as const

export interface ContentPlanSetting {
  /** Posts per week for the platforms the merchant set; platforms left out keep the default */
  readonly weeklyFrequency: Partial<Record<(typeof PLAN_PLATFORMS)[number], number>>
  readonly avoidTopics: readonly string[]
  /** YYYY-MM-DD days on which nothing may be posted */
  readonly blackoutDates: readonly string[]
  /** F2-08 product ids; on save, left out keeps the stored choice */
  readonly focusProductIds?: readonly string[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)

export function parseContentPlanSetting(body: unknown): ContentPlanSetting {
  const { weeklyFrequency: freq, avoidTopics: topics, blackoutDates: dates, focusProductIds: focus } = body as Record<string, unknown>
  const invalid = () => new AppError('invalid_input', 'invalid posting plan')
  if (!freq || typeof freq !== 'object' || !Array.isArray(topics) || !Array.isArray(dates)) throw invalid()
  for (const [platform, n] of Object.entries(freq)) {
    if (!(PLAN_PLATFORMS as readonly string[]).includes(platform) || !Number.isInteger(n) || (n as number) < 0 || (n as number) > 21) throw invalid()
  }
  if (topics.length > 100 || !topics.every((t) => typeof t === 'string' && t.trim() !== '' && t.length <= 200)) throw invalid()
  if (dates.length > 366 || !dates.every(isDate)) throw invalid()
  // 50 is the column's limit (migration 0720)
  if (focus !== undefined && (!Array.isArray(focus) || focus.length > 50 || !focus.every((id) => typeof id === 'string' && UUID.test(id)))) throw invalid()
  return {
    ...(focus === undefined ? {} : { focusProductIds: [...new Set((focus as string[]).map((id) => id.toLowerCase()))] }),
    weeklyFrequency: freq as ContentPlanSetting['weeklyFrequency'],
    avoidTopics: [...new Set((topics as string[]).map((t) => t.trim()))],
    blackoutDates: [...new Set(dates as string[])].sort(),
  }
}

async function requirePlanAccess(tx: Tx, session: AdminSession): Promise<void> {
  const res = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
    session.tenantId,
    session.userId,
  ])
  const role = res.rows[0]?.role
  if (!role || !can({ role }, 'content_plan.manage', 'write')) throw new AppError('forbidden', 'no access to the content plan')
}

export async function loadContentPlan(db: Db, session: AdminSession): Promise<{ setting: ContentPlanSetting | null; connectedAccounts: number }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requirePlanAccess(tx, session)
    const setting = await tx.query<ContentPlanSetting>(
      `SELECT weekly_frequency AS "weeklyFrequency", avoid_topics AS "avoidTopics", blackout_dates::text[] AS "blackoutDates",
              focus_product_ids::text[] AS "focusProductIds"
         FROM content_plan_setting WHERE tenant_id = app_tenant_id()`,
    )
    const accounts = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM social_account WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE'")
    const { focusProductIds, ...rules } = setting.rows[0] ?? {}
    const stored = setting.rows[0] ? (focusProductIds?.length ? { ...rules, focusProductIds } : rules) : null
    return { setting: stored as ContentPlanSetting | null, connectedAccounts: accounts.rows[0]?.n ?? 0 }
  })
}

export async function saveContentPlan(db: Db, session: AdminSession, setting: ContentPlanSetting): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePlanAccess(tx, session)
    const focus = setting.focusProductIds ?? null
    if (focus?.length) {
      const own = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM product WHERE tenant_id = app_tenant_id() AND id = ANY($1::uuid[])', [focus])
      if (own.rows[0]?.n !== focus.length) throw new AppError('invalid_input', 'unknown focus product')
    }
    await tx.query(
      `INSERT INTO content_plan_setting (tenant_id, weekly_frequency, avoid_topics, blackout_dates, focus_product_ids)
       VALUES (app_tenant_id(), $1::jsonb, $2::text[], $3::date[], coalesce($4::uuid[], '{}'))
       ON CONFLICT (tenant_id) DO UPDATE
         SET weekly_frequency = EXCLUDED.weekly_frequency, avoid_topics = EXCLUDED.avoid_topics, blackout_dates = EXCLUDED.blackout_dates,
             focus_product_ids = coalesce($4::uuid[], content_plan_setting.focus_product_ids)`,
      [JSON.stringify(setting.weeklyFrequency), setting.avoidTopics, setting.blackoutDates, focus],
    )
  })
}
