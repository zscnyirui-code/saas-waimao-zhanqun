// POST /api/ops/dsar/requests/:ticketId  接手、核验身份、记录步骤、办结个人数据请求。
import { isAppError } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'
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
    // 法律保全要单独说清楚，页面不能只提示“请求已变化”
    if (isAppError(error) && error.message.startsWith('erasure is blocked by a legal hold')) {
      return opsJsonFailure('conflict', undefined, { reason: 'legal_hold' })
    }
    if (isAppError(error) && error.message === 'workspace export too large') {
      return opsJsonFailure('conflict', undefined, { reason: 'export_too_large' })
    }
    return mapOpsRouteError(error)
  }
}
