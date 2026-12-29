import { isAppError } from '@platform/core'
import { listArgs, pageNumber } from '@/components/list-cap'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createMerchantQuoteDraft, createQuoteDraftSchema } from '@/server/merchant-quotes-payments'
import { archivedProductResponse } from '@/server/quote-archived-products'
import { listMerchantQuotesAndPaymentsWithCustomers } from '@/server/quote-list'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const params = new URL(request.url).searchParams
    // [search, page, waiting only]
    const asked: [string?, number?, boolean?] =
      params.get('status') === 'waiting'
        ? [params.get('q')?.trim() ?? '', pageNumber(params.get('page') ?? undefined), true]
        : listArgs(params.get('q'), params.get('page'))
    const snapshot = await listMerchantQuotesAndPaymentsWithCustomers(await getDb(), session, ...asked)
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 524_288 }) // 50 lines of 2000 characters
    if (auth instanceof Response) return auth
    const parsed = createQuoteDraftSchema.safeParse(auth.body)
    if (!parsed.success) {
      const currency = parsed.error.issues.some((issue) => issue.path[0] === 'currency')
      return jsonFailure('invalid_input', undefined, currency ? { field: 'currency', message: 'currency must be a 3-letter code such as USD' } : undefined)
    }
    const quote = await createMerchantQuoteDraft(await getDb(), auth.session, parsed.data)
    return jsonOk({ quote }, 201)
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'expired_validity') {
      return jsonFailure('validation_failed', 422, { reason: 'expired_validity' })
    }
    // a line amount or the total past what the database can hold (numeric_value_out_of_range)
    if ((error as { code?: unknown } | null)?.code === '22003') return jsonFailure('validation_failed', 422, { reason: 'amount_too_large' })
    return archivedProductResponse(error) ?? mapRouteError(error)
  }
}
