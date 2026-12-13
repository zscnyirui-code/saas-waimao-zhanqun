import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readPaymentRequestStatus } from '@/server/payment-request-status'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { requestId } = await params
    if (!uuid.test(requestId)) return failure('not_found')
    const paymentRequest = await readPaymentRequestStatus(await getDb(), session, requestId)
    return Response.json({ paymentRequest }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthenticated')) return failure(e.code)
    return failure('external_unavailable')
  }
}
