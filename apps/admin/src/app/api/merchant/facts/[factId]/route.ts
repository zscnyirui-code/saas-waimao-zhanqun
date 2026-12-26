import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requestFactLocale } from '@/server/fact-locale'
import { editFactDraftSchema, updateMerchantDraftFact } from '@/server/merchant-fact-review'

export const dynamic = 'force-dynamic'

export async function PATCH(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const parsed = editFactDraftSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await updateMerchantDraftFact(await getDb(), auth.session, factId, parsed.data, requestFactLocale(request)))
  } catch (error) {
    return mapRouteError(error)
  }
}
