// 运营台租户注销与数据退场工作流快照接口 GET /api/ops/tenant-offboard（直连已关闭 tenant 与 deletion_record）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取租户注销退场与删除证明台账')
    if (auth instanceof Response) return auth

    const canWrite = auth.staff.opsRole === 'OPS_SUPER_ADMIN' || auth.staff.opsRole === 'OPS_RISK'
    const workflows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取租户退场工作流快照' }, async (tx) => {
      const closedRes = await tx.query<{
        tenant_id: string
        merchant_name: string
        slug: string
        updated_at: Date | string
        del_id: string | null
        del_outcome: string | null
        del_finished_at: Date | string | null
      }>(
        `SELECT t.id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS merchant_name,
                t.slug,
                t.updated_at,
                dr.id::text AS del_id,
                dr.outcome AS del_outcome,
                dr.finished_at AS del_finished_at
           FROM tenant t
           LEFT JOIN LATERAL (
             SELECT id, outcome, finished_at
               FROM deletion_record d
              WHERE d.tenant_id = t.id
              ORDER BY d.finished_at DESC
              LIMIT 1
           ) dr ON true
          WHERE t.status = 'CLOSED'
          ORDER BY t.updated_at DESC
          LIMIT 100`,
      )

      return closedRes.rows.map((r) => ({
        workflowId: r.del_id ?? r.tenant_id,
        tenantId: r.tenant_id,
        merchantName: r.merchant_name,
        primaryDomain: `${r.slug}.storefront.residential-agent.com`,
        deactivatedAt: toIso(r.updated_at),
        coolingOffCompleted: r.del_outcome === 'SUCCEEDED',
        legalHoldActive: false,
        cdnConfigured: false,
        completionReceipt:
          r.del_outcome === 'SUCCEEDED' && r.del_id
            ? {
                receiptRef: r.del_id,
                completedAt: toIso(r.del_finished_at ?? r.updated_at),
                ticketRef: 'OPS-DELETION-RECORD',
              }
            : undefined,
      }))
    })

    return opsJsonOk({ canWrite, workflows })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
