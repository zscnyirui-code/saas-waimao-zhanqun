import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { canStaffReadKybCases, canStaffWriteKybCases } from '@/server/ops-kyb-processing-api'
import { listRedactedOpsKybCasesFromDb } from '../../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取企业验证案件快照')
    if (auth instanceof Response) return auth

    if (!canStaffReadKybCases(auth.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const parsedLimit = limitParam !== null ? Number(limitParam) : undefined
    if (limitParam !== null && (!Number.isInteger(parsedLimit) || (parsedLimit ?? 0) < 1 || (parsedLimit ?? 0) > 200)) {
      return opsJsonFailure('invalid_input')
    }

    const cases = await listRedactedOpsKybCasesFromDb(auth.db, {
      staffId: auth.staff.staffId,
      caseId: url.searchParams.get('caseId'),
      status: url.searchParams.get('status'),
      queueStatus: url.searchParams.get('queueStatus'),
      keyword: url.searchParams.get('keyword') ?? url.searchParams.get('q'),
      tenantIds: auth.qaTenantIds,
      limit: parsedLimit,
    })

    return opsJsonOk({
      canWrite: canStaffWriteKybCases(auth.staff.staffRole) && !auth.qaTenantIds,
      staffRole: auth.staff.staffRole,
      cases,
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
