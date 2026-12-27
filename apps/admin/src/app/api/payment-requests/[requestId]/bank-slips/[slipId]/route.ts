import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { announceSlipPayment } from '@/server/bank-slip-webhook'
import { getDb } from '@/server/db'
import { reviewBankSlipSchema, reviewMerchantBankSlip } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

async function handleReview(request: Request, params: Promise<{ requestId: string; slipId: string }>): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId, slipId } = await params
    if (!isValidUuid(requestId) || !isValidUuid(slipId)) return jsonFailure('not_found')
    const parsed = reviewBankSlipSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    if (parsed.data.slipId && parsed.data.slipId !== slipId) return jsonFailure('invalid_input')
    const db = await getDb()
    const result = await reviewMerchantBankSlip(db, auth.session, requestId, slipId, parsed.data)
    if (result.settledNow) announceSlipPayment(db, auth.session, result.paymentRequest)
    return jsonOk(result)
  } catch (error) {
    if (isAppError(error) && (error.message === 'over_due' || error.message === 'possible_duplicate'))
      return jsonFailure('conflict', 409, { reason: error.message })
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ requestId: string; slipId: string }> }): Promise<Response> {
  return handleReview(request, params)
}

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string; slipId: string }> }): Promise<Response> {
  return handleReview(request, params)
}
