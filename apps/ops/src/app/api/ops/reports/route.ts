import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { listOpsAbuseReportsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取页脚举报与安全队列')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    const reports = await listOpsAbuseReportsFromDb(auth.db, {
      staffId: auth.staff.staffId,
      status: url.searchParams.get('status') ?? undefined,
      source: url.searchParams.get('source') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
      tenantId: url.searchParams.get('tenantId') ?? undefined,
      tenantIds: auth.qaTenantIds,
      search: url.searchParams.get('search') ?? undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    })

    return opsJsonOk({ reports })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
