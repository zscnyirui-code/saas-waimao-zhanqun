import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { listShotItems } from '@/server/shot-list'
import { failure, fromError, headers, uuid } from './http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ planId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { planId } = await params
    const query = new URL(request.url).searchParams
    const after = query.get('after')
    if (!uuid.test(planId) || query.size > (after === null ? 0 : 1) || (after !== null && !uuid.test(after))) return failure('invalid_input')
    return Response.json(await listShotItems(await getDb(), session, planId, after), { headers })
  } catch (e) {
    return fromError(e)
  }
}
