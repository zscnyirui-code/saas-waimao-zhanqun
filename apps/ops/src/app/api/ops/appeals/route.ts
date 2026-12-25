// POST /api/ops/appeals：另一位员工裁决商户对处置的申诉。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { decideOpsAppeal } from '@/server/ops-appeals'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台裁决商户申诉' })
    if (auth instanceof Response) return auth
    await decideOpsAppeal(auth.db, auth.staff.staffId, auth.body)
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
