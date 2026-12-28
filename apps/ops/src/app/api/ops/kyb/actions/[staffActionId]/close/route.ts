// The proposer withdraws, or another staff member sends back, a KYB decision that is still waiting for the second person.
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { canStaffWriteKybCases, closeOpsKybDecisionFromApi } from '@/server/ops-kyb-processing-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly staffActionId: string }> }): Promise<Response> {
  try {
    const mut = await requireOpsJsonMutation(request, { reason: '运营台接口撤回或退回待复核的企业验证判定' })
    if (mut instanceof Response) return mut
    if (!canStaffWriteKybCases(mut.staff.staffRole)) return opsJsonFailure('forbidden')

    const { staffActionId } = await context.params
    return opsJsonOk(await closeOpsKybDecisionFromApi(mut.db, { staffId: mut.staff.staffId, staffActionId, body: mut.body }))
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
