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
    return mapRouteError(error)
  }
}
