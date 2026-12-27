import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { submitQuoteForApproval } from '@/server/quote-approval'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    return jsonOk(await submitQuoteForApproval(await getDb(), auth.session, quoteId))
  } catch (error) {
    if (isAppError(error) && error.message === 'all quote lines must be priced before sending') {
      return jsonFailure('conflict', 409, { reason: 'unpriced_lines' })
    }
    return mapRouteError(error)
  }
}
