// A3-02：面向已登录商户的无参数入口。租户、成员只能由服务端会话提供。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { startOrResumeOnboarding } from '@/server/onboarding-session'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

// Next 的 Node 入口对零字节 POST 也可能提供流；区分空流与正文，不把整个请求缓冲进内存。
async function hasPayload(request: Request): Promise<boolean> {
  if (!request.body) return false
  const reader = request.body.getReader()
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return false
      if (chunk.value.byteLength > 0) return true
    }
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search || (await hasPayload(request))) return failure('invalid_input')

    const progress = await startOrResumeOnboarding(await getDb(), session)
    return Response.json({ session: progress }, { headers })
  } catch (error) {
    if (isAppError(error) && error.code === 'forbidden') return failure('forbidden')
    // asTenant 在业务回调之前验证 ACTIVE 成员，目前仅抛出普通 Error。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
