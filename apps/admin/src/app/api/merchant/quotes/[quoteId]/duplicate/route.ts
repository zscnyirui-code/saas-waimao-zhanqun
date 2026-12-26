import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { archivedProductResponse } from '@/server/quote-archived-products'
import { duplicateMerchantQuote } from '@/server/quote-list'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    return jsonOk(await duplicateMerchantQuote(await getDb(), auth.session, quoteId))
  } catch (error) {
    return archivedProductResponse(error) ?? mapRouteError(error)
  }
}
