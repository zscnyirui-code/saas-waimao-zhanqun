import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { readCompanyStoryEditBaseline } from '@platform/db-repositories/company-story-edit-baseline'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    const origin = request.headers.get('origin')
    if (origin !== null && origin !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')

    // 原文和编辑版本须来自同一快照。已有档案的空故事也是合法基线。
    const { expectedStory, expectedRevision } = await readCompanyStoryEditBaseline(await getDb(), session)
    return Response.json({ expectedStory, expectedRevision }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}
