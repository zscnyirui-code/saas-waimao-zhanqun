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
      keptBuyerLink: quote.keptBuyerLink,
    })
  } catch (error) {
    // The refusals a member can fix: name them so the page can say what to do.
    if (isAppError(error) && error.message === 'all quote lines must be priced before sending') {
      return jsonFailure('conflict', 409, { reason: 'unpriced_lines' })
    }
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'quote_sanity_failed') {
      const problems = (error.details as { problems?: string[] }).problems ?? []
      return jsonFailure('validation_failed', 422, { reason: 'quote_sanity_failed', problems })
    }
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'expired_validity') {
      return jsonFailure('validation_failed', 422, { reason: 'expired_validity' })
    }
    return mapRouteError(error)
  }
}
