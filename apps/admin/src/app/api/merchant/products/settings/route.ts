import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { getPriceDisplay, priceDisplaySchema, setPriceDisplay } from '@/server/product-category-setting'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ priceDisplay: await getPriceDisplay(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = priceDisplaySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk({ priceDisplay: await setPriceDisplay(await getDb(), auth.session, parsed.data.priceDisplay) })
  } catch (error) {
    return mapRouteError(error)
  }
}
