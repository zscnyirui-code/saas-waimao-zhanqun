import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createMerchantProduct, createProductSchema, listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const snapshot = await listMerchantProductsSnapshot(await getDb(), session)
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = createProductSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const product = await createMerchantProduct(await getDb(), auth.session, parsed.data)
    return jsonOk({ product }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
