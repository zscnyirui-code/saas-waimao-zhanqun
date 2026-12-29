import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { rejectMerchantDraftFact } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const reason = String((auth.body as { reason?: unknown } | null)?.reason ?? '')
      .trim()
      .slice(0, 500)
    if (!reason) return jsonFailure('validation_failed', 422, { reason: 'reason_required' })
    await rejectMerchantDraftFact(await getDb(), auth.session, factId, reason)
    return jsonOk({ ok: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
