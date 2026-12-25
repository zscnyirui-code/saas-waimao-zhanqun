import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { executeOpsEnforcementTriageInDb } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台分拣绑定入站举报至目标租户' })
    if (auth instanceof Response) return auth
    const result = await executeOpsEnforcementTriageInDb(auth.db, { staff: auth.staff, body: auth.body })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
