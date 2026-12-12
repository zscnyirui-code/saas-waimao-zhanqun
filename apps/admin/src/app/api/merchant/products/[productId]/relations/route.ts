import { getDb } from '@/server/db'
import { listProductRelations } from '@/server/product-relations'
import { currentSession } from '@/server/session'
import { failure, fromError, headers, uuid } from './http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { productId } = await params
    const query = new URL(request.url).searchParams
    const after = query.get('after')
    if (!uuid.test(productId) || query.size > (after === null ? 0 : 1) || (after !== null && !uuid.test(after))) return failure('invalid_input')
    return Response.json(await listProductRelations(await getDb(), session, productId, after), { headers })
  } catch (e) {
    return fromError(e)
  }
}
