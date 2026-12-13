import { getDb } from '@/server/db'
import { listSavedVersions } from '@/server/page-saved-versions'
import { currentSession } from '@/server/session'
import { failure, fromError, headers, uuid, versionNumber } from './http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { pageId } = await params
    const query = new URL(request.url).searchParams
    const raw = query.get('before')
    const before = versionNumber(raw)
    if (!uuid.test(pageId) || query.size !== (raw === null ? 0 : 1) || (raw !== null && before === null)) return failure('invalid_input')
    return Response.json(await listSavedVersions(await getDb(), session, pageId, before), { headers })
  } catch (e) {
    return fromError(e)
  }
}
