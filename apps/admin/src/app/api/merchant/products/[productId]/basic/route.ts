import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { patchProductBasicSchema, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'

export const dynamic = 'force-dynamic'

export async function PATCH(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId } = await params
    if (!isValidUuid(productId)) return jsonFailure('not_found')
    const parsed = patchProductBasicSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const product = await updateMerchantProductBasic(await getDb(), auth.session, productId, parsed.data)
    return jsonOk({ product })
  } catch (error) {
    return mapRouteError(error)
  }
}
