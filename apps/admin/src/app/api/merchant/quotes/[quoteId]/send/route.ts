import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { approveAndSendMerchantQuote, sendQuoteBodySchema } from '@/server/merchant-quotes-payments'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    const parsed = sendQuoteBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const quote = await approveAndSendMerchantQuote(await getDb(), auth.session, quoteId, parsed.data)
    return jsonOk({
      quote,
      emailDispatched: false,
      buyerViewToken: quote.buyerViewToken,
      buyerViewUrl: quote.buyerViewUrl,
      buyerCheckoutUrl: quote.buyerCheckoutUrl,
    })
  } catch (error) {
    // The one refusal a member can fix: name it, so the page can say what to do.
    if (isAppError(error) && error.message === 'all quote lines must be priced before sending') {
      return jsonFailure('conflict', 409, { reason: 'unpriced_lines' })
    }
    return mapRouteError(error)
  }
}
