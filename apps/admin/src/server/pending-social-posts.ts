// Posts that passed the gates and wait for a person, for roles that may see the content plan.
import { AppError, can, type Role } from '@platform/core'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>

export async function countPendingSocialPosts(db: Db, session: AdminSession): Promise<number> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
      session.tenantId,
      session.userId,
    ])
    const role = member.rows[0]?.role
    if (!role || !can({ role }, 'content_plan.manage', 'read')) throw new AppError('forbidden', 'no access to the content plan')
    const res = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM social_post
        WHERE tenant_id = app_tenant_id() AND status = 'GATE_PASSED' AND confirmed_at IS NULL
          AND (confirmation_required OR f_post_requires_confirmation(tenant_id, id))`,
    )
    return res.rows[0]?.n ?? 0
  })
}

export type SocialPostBucket = 'pending' | 'scheduled' | 'published' | 'blocked' | 'failed'

export interface SocialPostBoard {
  counts: Record<SocialPostBucket, number>
  posts: { id: string; bucket: SocialPostBucket; platform: string; caption: string | null; publishAt: string; publishedUrl: string | null }[]
}

/** The stored posts behind the five status tabs on /marketing: a count per status and the latest of each. */
export async function loadSocialPostBoard(db: Db, session: AdminSession): Promise<SocialPostBoard> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
      session.tenantId,
      session.userId,
    ])
    const role = member.rows[0]?.role
    if (!role || !can({ role }, 'content_plan.manage', 'read')) throw new AppError('forbidden', 'no access to the content plan')
    const res = await tx.query<SocialPostBoard['posts'][number] & { total: number }>(
      `WITH p AS (
         SELECT id, platform, caption, publish_at, published_url,
                CASE WHEN status = 'GATE_PASSED' AND confirmed_at IS NULL
                          AND (confirmation_required OR f_post_requires_confirmation(tenant_id, id)) THEN 'pending'
                     WHEN status IN ('SCHEDULED', 'PUBLISHED', 'BLOCKED', 'FAILED') THEN lower(status) END AS bucket
           FROM social_post WHERE tenant_id = app_tenant_id()),
       ranked AS (
         SELECT p.*, count(*) OVER (PARTITION BY bucket) AS total, row_number() OVER (PARTITION BY bucket ORDER BY publish_at DESC) AS n
           FROM p WHERE bucket IS NOT NULL)
       SELECT id::text AS id, bucket, platform, caption, publish_at::text AS "publishAt", published_url AS "publishedUrl", total::int AS total
         FROM ranked WHERE n <= 20 ORDER BY publish_at DESC`,
    )
    const counts = { pending: 0, scheduled: 0, published: 0, blocked: 0, failed: 0 }
    for (const row of res.rows) counts[row.bucket] = row.total
    return { counts, posts: res.rows.map(({ total: _total, ...post }) => post) }
  })
}
