import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { queryStaffAuditLogs } from '@/server/staff-actions'
import { listOpsAuditLogsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口检索不可篡改审计日志')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    if (auth.qaTenantIds && (url.searchParams.get('view') !== 'staff' || !auth.qaTenantIds.includes(url.searchParams.get('tenantId')?.toLowerCase() ?? ''))) {
      return opsJsonFailure('forbidden')
    }
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    // The staff workbench consumes the same sanitized page contract as its SSR.
    // Preserve the existing raw repository API for established callers.
    if (url.searchParams.get('view') === 'staff') {
      const page = await queryStaffAuditLogs(
        { db: auth.db },
        {
          staffId: auth.staff.staffId,
          operatorQuery: url.searchParams.get('operatorQuery') ?? undefined,
          tenantId: url.searchParams.get('tenantId') ?? undefined,
          actionType: url.searchParams.get('actionType') ?? undefined,
          startTime: url.searchParams.get('startTime') ?? undefined,
          endTime: url.searchParams.get('endTime') ?? undefined,
          requestId: url.searchParams.get('requestId') ?? undefined,
          cursor: url.searchParams.get('cursor'),
          limit: Number.isFinite(limit) ? limit : undefined,
        },
      )
      const { items, nextCursor, hasMore } = page
      return opsJsonOk({ items, nextCursor, hasMore })
    }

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
