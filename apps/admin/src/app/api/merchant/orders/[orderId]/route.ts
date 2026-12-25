import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { advanceOrder, advanceOrderSchema } from '@/server/order-tracking'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { orderId } = await params
    if (!isValidUuid(orderId)) return jsonFailure('not_found')
    const body = advanceOrderSchema.safeParse(auth.body)
    if (!body.success) return jsonFailure('invalid_input')
    return jsonOk(await advanceOrder(await getDb(), auth.session, orderId, body.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
