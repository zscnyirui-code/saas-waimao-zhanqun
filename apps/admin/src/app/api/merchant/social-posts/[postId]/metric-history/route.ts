import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readPostMetricHistory } from '@/server/post-metric-history'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(_request: Request, { params }: { params: Promise<{ postId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { postId } = await params
    if (!uuid.test(postId)) return failure('invalid_input')
    const snapshots = await readPostMetricHistory(await getDb(), session, postId)
    return Response.json({ snapshots }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthenticated')) return failure(e.code)
    // asTenant 在进入回调前也会拒绝非在册成员；不透出库内错误详情。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
