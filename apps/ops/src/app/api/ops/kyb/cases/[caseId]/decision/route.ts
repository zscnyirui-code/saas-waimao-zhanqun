import { isAppError } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import {
  canStaffWriteKybCases,
  KYB_DECISION_WAITING,
  KYB_SECOND_PERSON_REQUIRED,
  redactOpsKybCaseSnapshot,
  submitOpsKybDecisionFromApi,
} from '@/server/ops-kyb-processing-api'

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
    // said apart from other conflicts: the page tells the staff member where the waiting one is
    if (isAppError(error) && error.message === KYB_DECISION_WAITING) return opsJsonFailure('conflict', 409, { reason: 'decision_waiting' })
    if (isAppError(error) && error.message === KYB_SECOND_PERSON_REQUIRED) {
      return opsJsonFailure('precondition_failed', 412, { reason: 'second_person_required' })
    }
    return mapOpsRouteError(error)
  }
}
