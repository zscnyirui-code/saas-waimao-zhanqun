// A7-02: the submitter reads the conversation of their own support ticket.
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { getOwnTicketThread, PRIVATE_HEADERS, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ ticketId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const { ticketId } = await context.params
    if (!UUID_RE.test(ticketId) || new URL(request.url).search) return ticketFailure('invalid_input')
    return Response.json(await getOwnTicketThread(await getDb(), session, ticketId), { headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
