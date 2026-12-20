import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { canStaffWriteKybCases, redactOpsKybCaseSnapshot, submitOpsKybDecisionFromApi } from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly caseId: string }> }): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口提交企业验证复核判定' })
    if (mut instanceof Response) return mut

    if (!canStaffWriteKybCases(mut.staff.staffRole)) {
      return opsJsonFailure('forbidden')
    }

    const { caseId } = await context.params
    const result = await submitOpsKybDecisionFromApi(mut.db, {
      staffId: mut.staff.staffId,
      caseId,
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
