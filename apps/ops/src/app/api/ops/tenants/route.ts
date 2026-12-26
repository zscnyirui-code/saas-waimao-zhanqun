import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { queryOpsTenantDirectoryRawFromDb } from '@/server/ops-tenant-directory-loader'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取租户列表')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined
    const rawSearch = (url.searchParams.get('search') ?? url.searchParams.get('q') ?? '').trim()

    const tenants = await queryOpsTenantDirectoryRawFromDb(auth.db, {
      staffId: auth.staff.staffId,
      qaTenantIds: auth.qaTenantIds,
      search: rawSearch || undefined,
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
