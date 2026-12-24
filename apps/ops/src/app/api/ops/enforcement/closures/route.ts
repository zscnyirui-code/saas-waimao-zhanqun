import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { executeOpsEnforcementClosureInDb } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台关联已生效合规处置完成举报结案' })
    if (auth instanceof Response) return auth
    const result = await executeOpsEnforcementClosureInDb(auth.db, { staff: auth.staff, body: auth.body })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
