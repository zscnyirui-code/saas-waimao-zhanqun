import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { deleteMerchantProductVariant, updateMerchantProductVariant, variantSchema } from '@/server/product-variant-write'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ productId: string; variantId: string }> }

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId, variantId } = await params
    if (!isValidUuid(productId) || !isValidUuid(variantId)) return jsonFailure('not_found')
    const parsed = variantSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await updateMerchantProductVariant(await getDb(), auth.session, productId, variantId, parsed.data)
    return jsonOk({ id: variantId })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId, variantId } = await params
    if (!isValidUuid(productId) || !isValidUuid(variantId)) return jsonFailure('not_found')
    await deleteMerchantProductVariant(await getDb(), auth.session, productId, variantId)
    return jsonOk({})
  } catch (error) {
    return mapRouteError(error)
  }
}
