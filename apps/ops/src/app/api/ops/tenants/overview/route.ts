// 运营台租户总览 KPI 接口 GET /api/ops/tenants/overview（直连 tenant / 五队列各表 / workflow_run，外部遥测诚实返回 null）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { KL_DAY_START } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取租户目录顶部聚合指标')
    if (auth instanceof Response) return auth

    const overview = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台租户目录 KPI 统计' }, async (tx) => {
      const tenantCountRes = await tx.query<{ c: number }>('SELECT count(*)::int AS c FROM tenant')
      // 与首页五队列同一口径
      const pendingRes = await tx.query<{ c: number }>(
        `SELECT ((SELECT count(*) FROM kyb_case WHERE status IN ('IN_REVIEW', 'NEEDS_INFO'))
               + (SELECT count(*) FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW'))
               + (SELECT count(*) FROM ticket WHERE status NOT IN ('RESOLVED', 'CLOSED'))
               + (SELECT count(*) FROM dispute WHERE closed_at IS NULL)
               + (SELECT count(*) FROM data_subject_request WHERE status NOT IN ('COMPLETED', 'REJECTED')))::int AS c`,
      )
      const workflowFailedRes = await tx.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM workflow_run WHERE status = 'FAILED' AND started_at >= ${KL_DAY_START}`,
      )

      return {
        totalTenants: Number(tenantCountRes.rows[0]?.c ?? 0),
        pendingQueueCount: Number(pendingRes.rows[0]?.c ?? 0),
        failedWorkflowsToday: Number(workflowFailedRes.rows[0]?.c ?? 0),
        externalTelemetryRate: null,
      }
    })

    return opsJsonOk({ overview })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
