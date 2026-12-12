import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readReleaseQaReport } from '@/server/release-qa-report'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const releaseIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(_request: Request, { params }: { params: Promise<{ releaseId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { releaseId } = await params
    if (!releaseIdPattern.test(releaseId)) return failure('not_found')
    const result = await readReleaseQaReport(await getDb(), session, releaseId)
    return Response.json(result, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthenticated')) return failure(e.code)
    return failure('external_unavailable')
  }
}
