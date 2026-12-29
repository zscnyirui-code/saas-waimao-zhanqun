import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { updateMerchantQuoteDraft, updateQuoteDraftSchema } from '@/server/merchant-quotes-payments'
import { archivedProductResponse } from '@/server/quote-archived-products'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    return jsonOk(await readMerchantQuoteEditorSnapshot(await getDb(), session, quoteId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 524_288 }) // 50 lines of 2000 characters
    if (auth instanceof Response) return auth
    const { quoteId } = await params
    if (!isValidUuid(quoteId)) return jsonFailure('not_found')
    const parsed = updateQuoteDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const db = await getDb()
    await updateMerchantQuoteDraft(db, auth.session, quoteId, parsed.data)
    // 回读带上新的版本时间戳，下一次保存据此核对
    const { quote } = await readMerchantQuoteEditorSnapshot(db, auth.session, quoteId)
    return jsonOk({ quote })
  } catch (error) {
    if (isAppError(error) && (error.details as { reason?: string } | undefined)?.reason === 'expired_validity') {
      return jsonFailure('validation_failed', 422, { reason: 'expired_validity' })
    }
    // a line amount or the total past what the database can hold (numeric_value_out_of_range)
    if ((error as { code?: unknown } | null)?.code === '22003') return jsonFailure('validation_failed', 422, { reason: 'amount_too_large' })
    return archivedProductResponse(error) ?? mapRouteError(error)
  }
}
