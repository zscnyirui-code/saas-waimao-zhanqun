import { isAppError } from '@platform/core'
import { pageNumber } from '@/components/list-cap'
import { type ApiFailureCode, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  createMerchantPaymentRequest,
  createPaymentRequestSchema,
  listMerchantQuotesAndPayments,
  PAYMENT_PLAN_CHANGED,
} from '@/server/merchant-quotes-payments'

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
    const { paymentRequests, channels, paymentRequestTotal, paymentStatusCounts } = snapshot
    return jsonOk({ paymentRequests, channels, paymentRequestTotal, paymentStatusCounts })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = createPaymentRequestSchema.safeParse(auth.body)
    if (!parsed.success) {
      const hasUrlIssue = parsed.error.issues.some((issue) => issue.path.includes('paymentLinkUrl'))
      if (hasUrlIssue) {
        return jsonFailure('invalid_input', 400, { reason: 'payment_link_not_https' })
      }
      const hasExpiryIssue = parsed.error.issues.some((issue) => issue.path.includes('expiresAt'))
      if (hasExpiryIssue) {
        return jsonFailure('invalid_input', 400, { reason: 'expired_request_window' })
      }
      return jsonFailure('invalid_input')
    }
    const paymentRequest = await createMerchantPaymentRequest(await getDb(), auth.session, parsed.data)
    return jsonOk({ paymentRequest }, 201)
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === PAYMENT_PLAN_CHANGED) {
      return jsonFailure('conflict', 409, { reason: PAYMENT_PLAN_CHANGED })
    }
    if (isAppError(error) && HANDLED_FAILURE_CODES.has(error.code) && error.details && typeof error.details === 'object' && !Array.isArray(error.details)) {
      return jsonFailure(error.code as ApiFailureCode, undefined, error.details as Record<string, unknown>)
    }
    return mapRouteError(error)
  }
}
