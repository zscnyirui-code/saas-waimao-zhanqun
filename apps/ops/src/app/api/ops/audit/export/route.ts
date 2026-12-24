// POST /api/ops/audit/export: writes the DATA_EXPORT audit entry (one per idempotency key) and returns the sanitized CSV.
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { exportStaffAuditCsv, isStaffActionError } from '@/server/staff-actions'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口导出脱敏审计日志' })
    if (mut instanceof Response) return mut

    const { filters, reason, idempotencyKey } = mut.body
    if (typeof reason !== 'string' || typeof idempotencyKey !== 'string') return opsJsonFailure('invalid_input')

    const result = await exportStaffAuditCsv(
      { db: mut.db, staffRole: mut.staff.staffRole },
      {
        staffId: mut.staff.staffId,
        filters: typeof filters === 'object' && filters !== null ? filters : undefined,
        reason,
        idempotencyKey,
      },
    )
    const { csv, filename, rowCount, truncated, exportAuditEntry } = result
    return opsJsonOk({ csv, filename, rowCount, truncated, exportAuditEntry })
  } catch (error) {
    if (isStaffActionError(error)) return Response.json({ code: error.code, error: error.code }, { status: error.status })
    return mapOpsRouteError(error)
  }
}
