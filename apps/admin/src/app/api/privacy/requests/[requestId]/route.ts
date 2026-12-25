import { getDb } from '@/server/db'
import { getPrivacyRequest } from '@/server/privacy-requests'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const { requestId } = await context.params
    if (!UUID_RE.test(requestId)) return ticketFailure('invalid_input')
    return Response.json({ request: await getPrivacyRequest(await getDb(), session, requestId) }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
