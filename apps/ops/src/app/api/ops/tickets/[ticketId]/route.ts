import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { mutateOpsTicketInDb, readOpsTicketFromDb } from '@/server/ops-ticket'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, ctx: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取支持工单')
    if (auth instanceof Response) return auth
    const { ticketId } = await ctx.params
    return opsJsonOk(await readOpsTicketFromDb(auth.db, { staffId: auth.staff.staffId, ticketId, tenantIds: auth.qaTenantIds }))
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '运营台接口处理支持工单' })
    if (auth instanceof Response) return auth
    const { ticketId } = await ctx.params
    const { action, body, idempotencyKey } = auth.body
    const actor = { staffId: auth.staff.staffId, ticketId }
    if (action === 'claim') {
      await mutateOpsTicketInDb(auth.db, { ...actor, action })
    } else if (action === 'reply') {
      const text = typeof body === 'string' ? body.trim() : ''
      if (!text || text.length > 8000 || typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
        return opsJsonFailure('invalid_input')
      }
      await mutateOpsTicketInDb(auth.db, { ...actor, action, body: text, idempotencyKey: idempotencyKey.trim() })
    } else {
      return opsJsonFailure('invalid_input')
    }
    return opsJsonOk({ ok: true })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
