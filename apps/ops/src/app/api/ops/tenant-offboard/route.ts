// 运营台租户注销与数据退场工作流快照接口 GET /api/ops/tenant-offboard（直连已关闭 tenant、retention_policy、official_request、dispute 与 deletion_record）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { readOpsTenantOffboardPayload } from '@/server/ops-tenant-offboard'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取租户注销退场与删除证明台账')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const payload = await readOpsTenantOffboardPayload(auth.db, {
      staff: auth.staff,
      qaTenantIds: auth.qaTenantIds,
      q: url.searchParams.get('q') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
