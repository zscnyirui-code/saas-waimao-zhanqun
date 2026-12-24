// B1-12：只接收路径中的任务编号；租户和成员以服务端会话为准。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { getDb } from '@/server/db'
import { enqueueParseRetry } from '@/server/parse-job-retry'
import { currentSession } from '@/server/session'
import { readRetriedJob } from '@/server/source-read'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'not_found' | 'conflict' | 'invalid_input' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

// Next 的零字节 POST 也可能有流。遇到第一个非空块就拒绝，不解析或缓冲正文。
async function hasPayload(request: Request): Promise<boolean> {
  if (!request.body) return false
  const reader = request.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return false
      if (value.byteLength > 0) return true
    }
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { jobId } = await params
    if (!uuid.test(jobId)) return failure('not_found')
    if (url.search || (await hasPayload(request))) return failure('invalid_input')

    const db = await getDb()
    const queued = await enqueueParseRetry(db, session, jobId)
    // no parse worker is deployed: the attempt is read here; if that fails it simply stays queued
    const job = await readRetriedJob(db, session, queued).catch(() => queued)
    return Response.json({ job }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'not_found' || error.code === 'conflict')) return failure(error.code)
    // asTenant 在进入业务事务前验证成员，未通过时使用普通 Error。
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
