// A7-02: the submitter may check the stored progress of their own support ticket, and close or reopen it.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { readJsonWrite, setOwnTicketStatus, ticketError } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const ticketRef = /^(?:Ref\s+)?TKT-(?:\d{1,4}-)?([a-f0-9]{6,12})$/i
type Progress = { status: string; firstResponseDueAt: Date | null; firstRespondedAt: Date | null }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}
export async function GET(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { ticketId } = await context.params
    const trimmed = ticketId.trim()
    const isUuid = uuid.test(trimmed)
    const refMatch = isUuid ? null : ticketRef.exec(trimmed)
    if ((!isUuid && !refMatch) || new URL(request.url).search) return failure('invalid_input')
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      isUuid
        ? tx.query<Progress>(
            `SELECT status, first_response_due_at AS "firstResponseDueAt", first_responded_at AS "firstRespondedAt"
             FROM ticket WHERE tenant_id=$1::uuid AND opened_by=$2::uuid AND id=$3::uuid`,
            [session.tenantId, session.userId, trimmed],
          )
        : tx.query<Progress>(
            `SELECT status, first_response_due_at AS "firstResponseDueAt", first_responded_at AS "firstRespondedAt"
             FROM ticket
             WHERE tenant_id=$1::uuid AND opened_by=$2::uuid AND right(replace(id::text, '-', ''), length($3)) = $3
             ORDER BY created_at DESC, id DESC
             LIMIT 1`,
            [session.tenantId, session.userId, (refMatch?.[1] ?? '').toLowerCase()],
          ),
    )
    const row = rows[0]
    if (!row) return failure('not_found')
    // No deadlines are computed here: null is meaningful for an unassigned deadline or a pending first response.
    return Response.json({ status: row.status, firstResponseDueAt: row.firstResponseDueAt, firstRespondedAt: row.firstRespondedAt }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const { ticketId } = await context.params
    const next = (input.body as { status?: unknown } | null)?.status
    if (!uuid.test(ticketId) || (next !== 'OPEN' && next !== 'CLOSED')) return failure('invalid_input')
    return Response.json(await setOwnTicketStatus(await getDb(), session, ticketId, next), { headers })
  } catch (error) {
    return ticketError(error)
  }
}
