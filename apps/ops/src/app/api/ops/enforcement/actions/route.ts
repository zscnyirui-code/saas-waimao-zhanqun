import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { executeOpsEnforcementActionInDb } from '@/server/ops-enforcement-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台提交四级合规处置记录' })
    if (auth instanceof Response) return auth
    const result = await executeOpsEnforcementActionInDb(auth.db, { staff: auth.staff, body: auth.body })
    return opsJsonOk(result)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
