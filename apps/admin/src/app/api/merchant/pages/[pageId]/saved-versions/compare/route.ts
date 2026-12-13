import { getDb } from '@/server/db'
import { compareSavedVersions } from '@/server/page-saved-versions'
import { currentSession } from '@/server/session'
import { failure, fromError, headers, uuid, versionNumber } from '../http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { pageId } = await params
    const query = new URL(request.url).searchParams
    const from = versionNumber(query.get('from'))
    const to = versionNumber(query.get('to'))
    if (!uuid.test(pageId) || query.size !== 2 || from === null || to === null) return failure('invalid_input')
    return Response.json(await compareSavedVersions(await getDb(), session, pageId, from, to), { headers })
  } catch (e) {
    return fromError(e)
  }
}
