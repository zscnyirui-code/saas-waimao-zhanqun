import { publicUrl } from '@platform/access-gate'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { dismissShotItem } from '@/server/shot-list'
import { failure, fromError, headers, uuid } from '../../http'

export const dynamic = 'force-dynamic'

// 零字节 POST 也可能有流；只读到首个非空块，不解析或累积请求正文。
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

export async function POST(request: Request, { params }: { params: Promise<{ planId: string; itemId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { planId, itemId } = await params
    if (!uuid.test(planId) || !uuid.test(itemId) || url.search || (await hasPayload(request))) return failure('invalid_input')
    const item = await dismissShotItem(await getDb(), session, planId, itemId)
    return Response.json({ item }, { headers })
  } catch (e) {
    return fromError(e)
  }
}
