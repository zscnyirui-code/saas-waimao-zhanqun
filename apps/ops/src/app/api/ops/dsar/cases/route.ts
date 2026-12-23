// 运营台数据主体请求（DSAR）工作流快照接口 GET /api/ops/dsar/cases（直连 data_subject_request 并返回无截断总数）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { queryOpsDsarWorkflowCasesFromDb } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取数据主体请求 DSAR 案件队列')
    if (auth instanceof Response) return auth

    const url = request ? new URL(request.url) : null
    const canWrite = auth.staff.opsRole === 'OPS_RISK' || auth.staff.opsRole === 'OPS_SUPER_ADMIN'
    const result = await queryOpsDsarWorkflowCasesFromDb(auth.db, {
      staffId: auth.staff.staffId,
      canWrite,
      roleFilter: url?.searchParams.get('role'),
      kindFilter: url?.searchParams.get('kind'),
      keyword: url?.searchParams.get('q'),
    })

    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
