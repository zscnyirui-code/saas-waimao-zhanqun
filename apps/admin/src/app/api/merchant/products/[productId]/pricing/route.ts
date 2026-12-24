import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { pricingSchema, readProductPricing, saveProductPricing } from '@/server/product-pricing'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ productId: string }> }

export async function GET(_request: Request, { params }: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { productId } = await params
    if (!isValidUuid(productId)) return jsonFailure('invalid_input')
    return jsonOk(await readProductPricing(await getDb(), session, productId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId } = await params
    const parsed = pricingSchema.safeParse(auth.body)
    if (!isValidUuid(productId) || !parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveProductPricing(await getDb(), auth.session, productId, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
