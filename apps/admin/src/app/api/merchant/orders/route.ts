import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createOrder, createOrderSchema, listOrders } from '@/server/order-tracking'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return jsonFailure('unauthenticated')
    return jsonOk(await listOrders(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const body = createOrderSchema.safeParse(auth.body)
    if (!body.success) return jsonFailure('invalid_input')
    return jsonOk(await createOrder(await getDb(), auth.session, body.data.quoteId))
  } catch (error) {
    return mapRouteError(error)
  }
}
