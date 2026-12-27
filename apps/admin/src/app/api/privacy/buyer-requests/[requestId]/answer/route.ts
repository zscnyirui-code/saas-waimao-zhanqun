// I5-04: the merchant finishes a buyer's request that needs no export or erasure ticket, with a note of what was done.
import { z } from 'zod'
import { answerBuyerRequest } from '@/server/buyer-privacy'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({ note: z.string().trim().min(8).max(1000), confirmed: z.literal(true) })
const STATUS = { ok: 200, not_found: 404, forbidden: 403, conflict: 409, precondition_failed: 412 } as const

export async function POST(request: Request, context: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const { requestId } = await context.params
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!UUID_RE.test(requestId) || !parsed.success) return ticketFailure('invalid_input')
    const outcome = await answerBuyerRequest(await getDb(), session, requestId, parsed.data.note)
    return Response.json(outcome === 'ok' ? { ok: true } : { code: outcome }, { status: STATUS[outcome], headers: PRIVATE_HEADERS })
  } catch (error) {
    return ticketError(error)
  }
}
