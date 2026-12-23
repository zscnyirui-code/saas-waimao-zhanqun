// 运营台租户总览 KPI 接口 GET /api/ops/tenants/overview（直连 tenant / kyb_case / abuse_report / workflow_run，外部遥测诚实返回 null）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取租户目录顶部聚合指标')
    if (auth instanceof Response) return auth

    const overview = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台租户目录 KPI 统计' }, async (tx) => {
      const tenantCountRes = await tx.query<{ c: number }>('SELECT count(*)::int AS c FROM tenant')
      const kybPendingRes = await tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM kyb_case WHERE status IN ('SUBMITTED', 'IN_REVIEW', 'APPEAL_SUBMITTED')",
      )
      const reportPendingRes = await tx.query<{ c: number }>("SELECT count(*)::int AS c FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW')")
      const workflowFailedRes = await tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM workflow_run WHERE status = 'FAILED' AND started_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date",
      )

      return {
        totalTenants: Number(tenantCountRes.rows[0]?.c ?? 0),
        pendingQueueCount: Number(kybPendingRes.rows[0]?.c ?? 0) + Number(reportPendingRes.rows[0]?.c ?? 0),
        failedWorkflowsToday: Number(workflowFailedRes.rows[0]?.c ?? 0),
        externalTelemetryRate: null,
      }
    })

    return opsJsonOk({ overview })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
