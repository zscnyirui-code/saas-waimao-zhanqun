// 运营台数据主体请求（DSAR）工作流快照接口 GET /api/ops/dsar/cases（直连 data_subject_request 并返回无截断总数）。
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { DSAR_WRITE_ROLES } from '@/server/ops-dsar'
import { queryOpsDsarWorkflowCasesFromDb } from '@/server/ops-workbench-loader'

export const dynamic = 'force-dynamic'

export async function GET(request?: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取数据主体请求 DSAR 案件队列')
    if (auth instanceof Response) return auth

    // 受限 QA 测试会话不得跨租户读取个人数据主体请求队列（与 /dsar-workflow 页面守卫一致）
    if (auth.qaTenantIds) {
      return opsJsonFailure('forbidden')
    }

    const url = request ? new URL(request.url) : null
    const canWrite = DSAR_WRITE_ROLES.includes(auth.staff.staffRole)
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
