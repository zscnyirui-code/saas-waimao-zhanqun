import type { StaffAuditFilterState } from '@/app/staff-audit/staff-audit-model'
import { mapOpsRouteError, OPS_NO_STORE_HEADERS, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { exportStaffAuditCsv, isStaffActionError, queryStaffAuditLogs, resolveQaAllowedTenantUuid } from '@/server/staff-actions'
import { listOpsAuditLogsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口检索不可篡改审计日志')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    let resolvedQaTenantId: string | undefined
    if (auth.qaTenantIds) {
      if (url.searchParams.get('view') !== 'staff') {
        return opsJsonFailure('forbidden')
      }
      const matchedQaTenant = resolveQaAllowedTenantUuid(url.searchParams.get('tenantId'), auth.qaTenantIds)
      if (!matchedQaTenant) {
        return opsJsonFailure('forbidden')
      }
      resolvedQaTenantId = matchedQaTenant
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
          tenantId: resolvedQaTenantId ?? url.searchParams.get('tenantId') ?? undefined,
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

/** Redacted CSV export; the export itself is recorded as a staff action before any row is returned */
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台导出脱敏审计 CSV' })
    if (auth instanceof Response) return auth
    const { reason, idempotencyKey, filters } = auth.body
    const exported = await exportStaffAuditCsv(
      { db: auth.db, staffRole: auth.staff.staffRole },
      {
        staffId: auth.staff.staffId,
        reason: typeof reason === 'string' ? reason : '',
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : '',
        filters: (filters ?? {}) as Partial<StaffAuditFilterState>,
      },
    )
    const { csv, filename, rowCount, exportAuditEntry } = exported
    return opsJsonOk({ csv, filename, rowCount, exportAuditEntry })
  } catch (error) {
    if (isStaffActionError(error)) return Response.json({ code: error.code }, { status: error.status, headers: OPS_NO_STORE_HEADERS })
    return mapOpsRouteError(error)
  }
}
