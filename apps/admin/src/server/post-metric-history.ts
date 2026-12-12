import { AppError, can, ROLES } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const readerRoles = ROLES.filter((role) => can({ role }, 'content_plan.manage', 'read'))

type Row = {
  may_read: boolean
  post_found: boolean
  as_of_date: string | null
  reach: string | null
  engagements: string | null
  clicks: string | null
}

// 同一快照先核对成员权限和帖子归属；只有指标没有帖子的孤立记录不能让帖子变得可见。
// 上限是已存的最近 30 条，不是 30 个自然日。三项累计值不合计、不补零，也不先转成 JS number。
const query = `
  WITH member_access AS (
    SELECT m.tenant_id, m.role = ANY($4::text[]) AS may_read
    FROM membership m JOIN tenant t ON t.id = m.tenant_id
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
      AND t.status IN ('ONBOARDING', 'ACTIVE')
  )
  SELECT a.may_read, p.id IS NOT NULL AS post_found, to_char(s.as_of_date,'YYYY-MM-DD') AS as_of_date,
         s.reach::text AS reach, s.engagements::text AS engagements, s.clicks::text AS clicks
  FROM member_access a
  LEFT JOIN social_post p ON a.may_read AND p.tenant_id = a.tenant_id AND p.id = $3
  LEFT JOIN social_post_metric s ON s.tenant_id = p.tenant_id AND s.social_post_id = p.id
  ORDER BY s.as_of_date DESC LIMIT 30`

export function readPostMetricHistory(db: Db, session: AdminSession, postId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, postId, readerRoles])
    if (!rows[0]?.may_read) throw new AppError('forbidden', '不能查看帖子指标')
    if (!rows[0].post_found) throw new AppError('not_found', '帖子不存在')
    return rows.flatMap((s) => (s.as_of_date === null ? [] : [{ asOfDate: s.as_of_date, reach: s.reach, engagements: s.engagements, clicks: s.clicks }]))
  })
}
