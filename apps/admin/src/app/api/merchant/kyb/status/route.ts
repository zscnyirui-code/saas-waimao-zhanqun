import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { readKybCaseStatus } from '@/server/kyb-case-status'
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
    // 本路由不接收租户或案件编号，唯一上下文是服务端会话。
    if (new URL(request.url).search) return failure('invalid_input')
    return Response.json({ case: await readKybCaseStatus(await getDb(), session) }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'forbidden' || e.code === 'unauthenticated')) return failure(e.code)
    // asTenant 在业务查询前也会检查成员是否仍然在册。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
