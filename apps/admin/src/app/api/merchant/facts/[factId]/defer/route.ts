import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { deferMerchantFact } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    const result = await deferMerchantFact(await getDb(), auth.session, factId)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
