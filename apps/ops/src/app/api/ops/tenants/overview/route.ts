// 运营台租户总览 KPI 接口 GET /api/ops/tenants/overview（直连 tenant / kyb_case / abuse_report / workflow_run，支持 qaTenantIds 隔离，外部遥测诚实返回 null）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { queryOpsTenantOverviewKpisFromDb } from '../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取租户目录顶部聚合指标')
    if (auth instanceof Response) return auth

    const overview = await queryOpsTenantOverviewKpisFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantIds: auth.qaTenantIds,
    })

    return opsJsonOk({ overview })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
