import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { listOpsAuditLogsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口检索不可篡改审计日志')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    const logs = await listOpsAuditLogsFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantId: url.searchParams.get('tenantId') ?? undefined,
      actorId: url.searchParams.get('actorId') ?? undefined,
      action: url.searchParams.get('action') ?? undefined,
      targetType: url.searchParams.get('targetType') ?? undefined,
      targetId: url.searchParams.get('targetId') ?? undefined,
      requestId: url.searchParams.get('requestId') ?? undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    })

    return opsJsonOk({ logs })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
