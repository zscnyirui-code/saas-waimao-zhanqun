// POST /api/ops/dsar/requests/:ticketId  接手、核验身份、记录步骤、办结个人数据请求。
import { mapOpsRouteError, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
import { mutateOpsDsarInDb } from '@/server/ops-dsar'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台处理个人数据请求' })
    if (auth instanceof Response) return auth
    const { ticketId } = await context.params
    await mutateOpsDsarInDb(auth.db, { staffId: auth.staff.staffId, email: auth.staff.email, ticketId, body: auth.body })
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
