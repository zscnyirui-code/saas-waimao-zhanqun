import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { decideApproval } from '@/server/automation-inbox-pg'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ approvalId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (input instanceof Response) return input
    const { approvalId } = await context.params
    const body = (input.body ?? {}) as { decision?: unknown; reason?: unknown }
    const decision = String(body.decision).toUpperCase()
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    if (!isValidUuid(approvalId) || (decision !== 'APPROVE' && decision !== 'REJECT') || (decision === 'REJECT' && !reason)) {
      return jsonFailure('invalid_input')
    }
    const { outcome, receiptId, buyerViewUrl } = await decideApproval(await getDb(), input.session, approvalId, decision, reason || null)
    return outcome === 'ok' ? jsonOk({ receiptId, buyerViewUrl, status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' }) : jsonFailure(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
