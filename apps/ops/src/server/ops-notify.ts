// 运营台发给商户成员的站内消息（notification，IN_APP）：与触发它的动作在同一事务里写。
import type { getOpsDb } from '@/server/db'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

/** tenantIds 为 null 表示全部未关闭的商户；roles 为 null 表示全部在职成员。返回新写入的条数。 */
export async function notifyMerchantMembers(
  tx: OpsTx,
  input: {
    readonly tenantIds: readonly string[] | null
    readonly roles: readonly string[] | null
    readonly eventType: string
    readonly payload: unknown
    readonly dedupeKey: string
  },
): Promise<number> {
  const res = await tx.query(
    `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, status, dedupe_key, event_type)
     SELECT m.tenant_id, m.user_id, 'IN_APP', $3, $4::jsonb, 'DELIVERED', $5, $3
       FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.status = 'ACTIVE' AND t.status <> 'CLOSED'
        AND ($1::uuid[] IS NULL OR m.tenant_id = ANY ($1::uuid[]))
        AND ($2::text[] IS NULL OR m.role = ANY ($2::text[]))
     ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
     RETURNING id`,
    [input.tenantIds, input.roles, input.eventType, JSON.stringify(input.payload), input.dedupeKey],
  )
  return res.rows.length
}
