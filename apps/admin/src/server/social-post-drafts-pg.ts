// /marketing/posts: drafts the merchant writes. Nothing sends them, so they are only ever a draft or withdrawn.
import { AppError, can, type Role } from '@platform/core'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

const PLATFORMS = ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS']

export interface DraftInput {
  readonly platform: string
  readonly body: string
  /** ISO time the merchant has in mind, or null */
  readonly plannedAt: string | null
}

export interface DraftItem extends DraftInput {
  readonly id: string
  readonly status: 'DRAFT' | 'WITHDRAWN'
}

export function parseDraft(input: unknown): DraftInput {
  const { platform, body, plannedAt } = input as Record<string, unknown>
  const validTime = plannedAt === null || (typeof plannedAt === 'string' && !Number.isNaN(Date.parse(plannedAt)))
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform) || typeof body !== 'string' || !body.trim() || body.length > 5000 || !validTime) {
    throw new AppError('invalid_input', 'invalid draft')
  }
  return { platform, body: body.trim(), plannedAt: plannedAt === null ? null : new Date(plannedAt as string).toISOString() }
}

async function requireDraftAccess(tx: Tx, session: AdminSession): Promise<void> {
  const res = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
    session.tenantId,
    session.userId,
  ])
  const role = res.rows[0]?.role
  if (!role || !can({ role }, 'content_plan.manage', 'write')) throw new AppError('forbidden', 'no access to post drafts')
}

export async function listDrafts(db: Db, session: AdminSession): Promise<{ drafts: DraftItem[]; counts: Record<DraftItem['status'], number> }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireDraftAccess(tx, session)
    const drafts = await tx.query<Omit<DraftItem, 'plannedAt'> & { plannedAt: Date | string | null }>(
      `SELECT id::text AS id, platform, body, planned_at AS "plannedAt", status FROM social_post_draft
        WHERE tenant_id = app_tenant_id() ORDER BY created_at DESC, id LIMIT 200`,
    )
    const totals = await tx.query<{ status: DraftItem['status']; n: number }>(
      'SELECT status, count(*)::int AS n FROM social_post_draft WHERE tenant_id = app_tenant_id() GROUP BY status',
    )
    const counts = { DRAFT: 0, WITHDRAWN: 0 }
    for (const row of totals.rows) counts[row.status] = row.n
    return { drafts: drafts.rows.map((d) => ({ ...d, plannedAt: d.plannedAt && new Date(d.plannedAt).toISOString() })), counts }
  })
}

export async function createDraft(db: Db, session: AdminSession, draft: DraftInput): Promise<string> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireDraftAccess(tx, session)
    const res = await tx.query<{ id: string }>(
      'INSERT INTO social_post_draft (tenant_id, platform, body, planned_at) VALUES (app_tenant_id(), $1, $2, $3::timestamptz) RETURNING id::text AS id',
      [draft.platform, draft.body, draft.plannedAt],
    )
    return (res.rows[0] as { id: string }).id
  })
}

/** Edits a draft, or withdraws it when `change` is 'withdraw'. A withdrawn draft stays as it is. */
export async function changeDraft(db: Db, session: AdminSession, id: string, change: DraftInput | 'withdraw'): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireDraftAccess(tx, session)
    const sql =
      change === 'withdraw'
        ? "UPDATE social_post_draft SET status = 'WITHDRAWN'"
        : 'UPDATE social_post_draft SET platform = $2, body = $3, planned_at = $4::timestamptz'
    const res = await tx.query(
      `${sql} WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'DRAFT' RETURNING id`,
      change === 'withdraw' ? [id] : [id, change.platform, change.body, change.plannedAt],
    )
    if (res.rows.length === 0) throw new AppError('not_found', 'draft not found')
  })
}
