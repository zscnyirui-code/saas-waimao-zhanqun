import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const limit = 10
type Row = {
  unpinned: boolean
  pack_code: string | null
  version: string | null
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED' | null
  published_at: Date | null
  has_more: boolean
} & ({ next_version: null } | { next_version: string; next_published_at: Date; added: string; removed: string })

// 不比较语义版本，不猜测祖先。取第 11 项仅判断还有没有更多；仅前 10 项比较两版品类代码集合。
const query = `
  WITH pin AS MATERIALIZED (
    SELECT t.industry_pack IS NULL AND t.industry_pack_version IS NULL AS unpinned,
           p.pack_code, p.version, p.status, p.published_at, p.id, p.pack_id
    FROM membership m JOIN tenant t ON t.id = m.tenant_id
    LEFT JOIN pack_version p ON p.pack_code = t.industry_pack AND p.version = t.industry_pack_version
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
      AND app_member_can(m.tenant_id, 'product.manage', 'read')
  ), successors AS MATERIALIZED (
    SELECT n.id, n.version, n.published_at FROM pin p
    JOIN pack_version n ON n.pack_id = p.pack_id AND n.based_on_version_id = p.id AND n.status = 'PUBLISHED'
    ORDER BY n.published_at DESC, n.version COLLATE "C" DESC LIMIT $3
  ), visible AS (
    SELECT id, version, published_at FROM successors ORDER BY published_at DESC, version COLLATE "C" DESC LIMIT $4
  )
  SELECT p.unpinned, p.pack_code, p.version, p.status, p.published_at,
         EXISTS(SELECT 1 FROM successors OFFSET $4) AS has_more, n.version AS next_version, n.published_at AS next_published_at,
         CASE WHEN n.id IS NOT NULL THEN (
           SELECT count(*)::text FROM pack_category c WHERE c.pack_version_id = n.id
             AND NOT EXISTS (SELECT 1 FROM pack_category prior WHERE prior.pack_version_id = p.id AND prior.code = c.code)
         ) END AS added,
         CASE WHEN n.id IS NOT NULL THEN (
           SELECT count(*)::text FROM pack_category c WHERE c.pack_version_id = p.id
             AND NOT EXISTS (SELECT 1 FROM pack_category newer WHERE newer.pack_version_id = n.id AND newer.code = c.code)
         ) END AS removed
  FROM pin p LEFT JOIN visible n ON true
  ORDER BY n.published_at DESC, n.version COLLATE "C" DESC`

export function readPackUpgradePreview(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, limit + 1, limit])
    const first = rows[0]
    if (!first) throw new AppError('forbidden', '不能查看行业包升级预览')
    if (first.unpinned) return { pinned: null, candidates: [], hasMore: false }
    // 外键或其历史数据异常不等于租户没有选过版本。
    if (first.pack_code === null || first.version === null || first.status === null) throw new AppError('external_unavailable', '锁定版本不可用')
    return {
      pinned: { packCode: first.pack_code, version: first.version, status: first.status, publishedAt: first.published_at?.toISOString() ?? null },
      candidates: rows.flatMap((row) =>
        row.next_version === null
          ? []
          : [{ version: row.next_version, publishedAt: row.next_published_at.toISOString(), addedCategoryCount: row.added, removedCategoryCount: row.removed }],
      ),
      hasMore: first.has_more,
    }
  })
}
