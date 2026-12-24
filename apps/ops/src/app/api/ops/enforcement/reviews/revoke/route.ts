import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { revokeOpsEnforcementReviewInDb } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台撤销驳回待复核高危处置' })
    if (auth instanceof Response) return auth
    const result = await revokeOpsEnforcementReviewInDb(auth.db, { staff: auth.staff, body: auth.body })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
