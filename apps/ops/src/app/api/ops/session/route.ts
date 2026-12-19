import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台查询当前平台员工真库会话')
    if (auth instanceof Response) return auth
    return opsJsonOk({ ok: true, staff: auth.staff })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
