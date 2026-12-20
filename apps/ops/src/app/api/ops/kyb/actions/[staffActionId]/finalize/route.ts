import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { canStaffWriteKybCases, finalizeOpsHighRiskKybDecisionFromApi, redactOpsKybCaseSnapshot } from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly staffActionId: string }> }): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口执行高危企业验证第二人复核' })
    if (mut instanceof Response) return mut

    if (!canStaffWriteKybCases(mut.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const { staffActionId } = await context.params
    const result = await finalizeOpsHighRiskKybDecisionFromApi(mut.db, {
      reviewerStaffId: mut.staff.staffId,
      staffActionId,
      body: mut.body,
    })

    if (!result.ok) {
      return opsJsonFailure('conflict', 409, {
        conflictCode: result.code,
        expectedVersion: result.expectedVersion,
        latestVersion: result.latestVersion,
        latestCase: redactOpsKybCaseSnapshot(result.latestCase),
      })
    }

    return opsJsonOk({
      status: result.status,
      staffActionId: result.staffActionId,
      previousVersion: result.previousVersion,
      committedVersion: result.committedVersion,
      kybCase: redactOpsKybCaseSnapshot(result.kybCase),
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
