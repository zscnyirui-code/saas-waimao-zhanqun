import { publicUrl } from '@platform/access-gate'
import { getDb } from '@/server/db'
import { isRelationKind, putProductRelation } from '@/server/product-relations'
import { currentSession } from '@/server/session'
import { failure, fromError, headers, uuid } from '../../http'

export const dynamic = 'force-dynamic'

// 未设置 Content-Length 的请求也检查实际字节；不用 text() 将正文全量读入内存。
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

export async function PUT(request: Request, { params }: { params: Promise<{ productId: string; relatedProductId: string; kind: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    const { productId, relatedProductId, kind } = await params
    if (!uuid.test(productId) || !uuid.test(relatedProductId) || productId.toLowerCase() === relatedProductId.toLowerCase() || !isRelationKind(kind))
      return failure('invalid_input')
    if (url.search || (await hasPayload(request))) return failure('invalid_input')
    const item = await putProductRelation(await getDb(), session, productId, relatedProductId, kind)
    return Response.json({ item }, { headers })
  } catch (e) {
    return fromError(e)
  }
}
