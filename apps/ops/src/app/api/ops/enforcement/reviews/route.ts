import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { approveOpsEnforcementReviewInDb } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台第二人复核批准高危站点处置' })
    if (auth instanceof Response) return auth
    const result = await approveOpsEnforcementReviewInDb(auth.db, { staff: auth.staff, body: auth.body })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
