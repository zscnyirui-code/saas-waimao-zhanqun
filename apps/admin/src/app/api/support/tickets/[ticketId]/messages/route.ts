// A7-02: the submitter replies on their own support ticket.
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, replyToOwnTicket, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({
  body: z.string().trim().min(1).max(8000),
  idempotencyKey: z.string().trim().min(1).max(128),
})

export async function POST(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const { ticketId } = await context.params
    const payload = schema.safeParse(input.body)
    if (!UUID_RE.test(ticketId) || !payload.success) return ticketFailure('invalid_input')
    const { created, ...result } = await replyToOwnTicket(await getDb(), session, ticketId, payload.data.body, payload.data.idempotencyKey)
    return Response.json(result, { status: created ? 201 : 200, headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
