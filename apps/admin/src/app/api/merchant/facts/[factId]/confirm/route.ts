import { isAppError } from '@platform/core'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requestFactLocale } from '@/server/fact-locale'
import { confirmFactSchema, confirmMerchantDraftFact } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const parsed = confirmFactSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const fact = await confirmMerchantDraftFact(await getDb(), auth.session, factId, requestFactLocale(request), parsed.data.evidence, parsed.data.certificate)
    return jsonOk({ fact })
  } catch (error) {
    // tell the page which evidence rule refused, so it can point to the evidence step
    const reason = isAppError(error) && error.code === 'conflict' ? (error.details as { reason?: string } | undefined)?.reason : undefined
    if (reason) return jsonFailure('conflict', undefined, { reason })
    return mapRouteError(error)
  }
}
