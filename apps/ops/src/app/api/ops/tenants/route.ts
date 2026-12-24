import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { listOpsTenantsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取租户列表')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    const tenants = await listOpsTenantsFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantIds: auth.qaTenantIds,
      search: url.searchParams.get('search') ?? url.searchParams.get('q') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      siteStatus: url.searchParams.get('siteStatus') ?? undefined,
      trustLevel: url.searchParams.get('trustLevel') ?? url.searchParams.get('tier') ?? undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    })

    return opsJsonOk({ tenants })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
