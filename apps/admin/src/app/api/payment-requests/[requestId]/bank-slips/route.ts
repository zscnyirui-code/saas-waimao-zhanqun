import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { announceSlipPayment } from '@/server/bank-slip-webhook'
import { getDb } from '@/server/db'
import {
  createBankSlipSchema,
  listMerchantPaymentRequestBankSlips,
  reviewBankSlipSchema,
  reviewMerchantBankSlip,
  submitOrReconcileBankSlip,
} from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const result = await listMerchantPaymentRequestBankSlips(await getDb(), session, requestId)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = createBankSlipSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    const result = await submitOrReconcileBankSlip(db, auth.session, requestId, parsed.data)
    if (result.settledNow) announceSlipPayment(db, auth.session, result.paymentRequest)
    return jsonOk(result, 201)
  } catch (error) {
    if (isAppError(error) && (error.message === 'over_due' || error.message === 'possible_duplicate'))
      return jsonFailure('conflict', 409, { reason: error.message })
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = reviewBankSlipSchema.safeParse(auth.body)
    if (!parsed.success || !parsed.data.slipId) return jsonFailure('invalid_input')
    const db = await getDb()
    const result = await reviewMerchantBankSlip(db, auth.session, requestId, parsed.data.slipId, parsed.data)
    if (result.settledNow) announceSlipPayment(db, auth.session, result.paymentRequest)
    return jsonOk(result)
  } catch (error) {
    if (isAppError(error) && (error.message === 'over_due' || error.message === 'possible_duplicate'))
      return jsonFailure('conflict', 409, { reason: error.message })
    return mapRouteError(error)
  }
}
