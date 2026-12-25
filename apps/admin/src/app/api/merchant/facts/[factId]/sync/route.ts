import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { syncFactPages } from '@/server/fact-tracking'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ factId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { factId } = await params
    if (!isValidUuid(factId)) return jsonFailure('not_found')
    return jsonOk(await syncFactPages(await getDb(), auth.session, factId))
  } catch (error) {
    return mapRouteError(error)
  }
}
