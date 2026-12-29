import { isAppError } from '@platform/core'
import { pageNumber } from '@/components/list-cap'
import { type ApiFailureCode, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  createMerchantPaymentRequest,
  createPaymentRequestSchema,
  listMerchantQuotesAndPayments,
  PAYMENT_LINK_HOST_NOT_ALLOWED,
  PAYMENT_PLAN_CHANGED,
  PAYMENT_REQUEST_EXISTS,
} from '@/server/merchant-quotes-payments'
import { mailNewPaymentRequest } from '@/server/payment-request-mail'

export const dynamic = 'force-dynamic'

const HANDLED_FAILURE_CODES: ReadonlySet<string> = new Set<ApiFailureCode>([
  'unauthenticated',
  'forbidden',
  'invalid_input',
  'not_found',
  'conflict',
  'precondition_failed',
  'validation_failed',
])

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const params = new URL(request.url).searchParams
    const [q, page, status] = [params.get('q') ?? '', pageNumber(params.get('page')), params.get('status') ?? undefined]
    const asked: [string?, number?, string?] = q || status || page > 1 ? [q, page, status] : []
    const snapshot = await listMerchantQuotesAndPayments(await getDb(), session, ...asked)
    const { quotes, paymentRequests, channels, paymentRequestTotal, paymentStatusCounts } = snapshot
    // the list shows no quote text, and 200 quotes with their lines are over a megabyte
    return jsonOk({ quotes: quotes.map(({ lines, notes, ...quote }) => quote), paymentRequests, channels, paymentRequestTotal, paymentStatusCounts })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = createPaymentRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    const paymentRequest = await createMerchantPaymentRequest(db, auth.session, parsed.data)
    return jsonOk({ paymentRequest, buyerMail: await mailNewPaymentRequest(db, auth.session, paymentRequest.id) }, 201)
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === PAYMENT_PLAN_CHANGED) {
      return jsonFailure('conflict', 409, { reason: PAYMENT_PLAN_CHANGED })
    }
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === PAYMENT_REQUEST_EXISTS) {
      return jsonFailure('conflict', 409, { reason: PAYMENT_REQUEST_EXISTS })
    }
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === PAYMENT_LINK_HOST_NOT_ALLOWED) {
      return jsonFailure('invalid_input', 400, { ...(error.details as Record<string, unknown>), reason: PAYMENT_LINK_HOST_NOT_ALLOWED })
    }
    if (isAppError(error) && HANDLED_FAILURE_CODES.has(error.code) && error.details && typeof error.details === 'object' && !Array.isArray(error.details)) {
      return jsonFailure(error.code as ApiFailureCode, undefined, error.details as Record<string, unknown>)
    }
    return mapRouteError(error)
  }
}
