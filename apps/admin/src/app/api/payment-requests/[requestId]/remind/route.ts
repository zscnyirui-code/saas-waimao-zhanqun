import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { remindMerchantPaymentRequest, remindPaymentRequestSchema } from '@/server/payment-request-detail-api'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { requestId } = await params
    if (!isValidUuid(requestId)) return jsonFailure('not_found')
    const parsed = remindPaymentRequestSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const result = await remindMerchantPaymentRequest(await getDb(), auth.session, requestId, parsed.data)
    return jsonOk(result)
  } catch (error) {
    if (isAppError(error) && error.code === 'external_unavailable' && error.message === 'B008_EMAIL_UNCONNECTED') {
      return jsonFailure('external_unavailable', undefined, {
        b008Connected: false,
        reason: 'B008_EMAIL_UNCONNECTED',
      })
    }
    return mapRouteError(error)
  }
}
