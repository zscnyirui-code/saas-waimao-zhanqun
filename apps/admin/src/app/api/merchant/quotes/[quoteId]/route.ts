import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readMerchantQuoteDetail, updateMerchantQuoteDraft, updateQuoteDraftSchema } from '@/server/merchant-quotes-payments'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    const detail = await readMerchantQuoteDetail(await getDb(), session, quoteId)
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    const parsed = updateQuoteDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const quote = await updateMerchantQuoteDraft(await getDb(), auth.session, quoteId, parsed.data)
    return jsonOk({ quote })
  } catch (error) {
    return mapRouteError(error)
  }
}
