import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readPackUpgradePreview } from '@/server/pack-upgrade-preview'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    // 行业包、版本、租户全部取自会话与已存锁定值，不接受覆盖参数。
    if (new URL(request.url).search) return failure('invalid_input')
    return Response.json(await readPackUpgradePreview(await getDb(), session), { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden')) return failure(e.code)
    // asTenant 在正常查询前也会拒绝失效成员。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
