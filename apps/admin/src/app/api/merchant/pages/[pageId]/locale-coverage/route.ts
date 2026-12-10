import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readPageLocaleCoverage } from '@/server/page-locale-coverage'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(_request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { pageId } = await params
    if (!uuid.test(pageId)) return failure('invalid_input')
    return Response.json({ locales: await readPageLocaleCoverage(await getDb(), session, pageId) }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'not_found')) return failure(e.code)
    // asTenant 在执行业务查询前也会拒绝失效成员。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
