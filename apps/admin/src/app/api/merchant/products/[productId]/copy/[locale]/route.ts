import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, OPEN_SITE_LOCALES } from '@platform/core'
import { readMerchantProductCopy } from '@platform/db-repositories/merchant-product-copy'
import { saveMerchantDraftProductCopy } from '@platform/db-repositories/merchant-product-copy-write'
import { z } from 'zod'
import { productCopyNeedsAiCheck, recordProductCopyCheck } from '@/server/ai-confirmation'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const target = z.object({ productId: z.guid(), locale: z.enum(OPEN_SITE_LOCALES) })

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request, { params }: { params: Promise<{ productId: string; locale: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')
    const path = target.safeParse(await params)
    if (!path.success) return failure('invalid_input')

    const db = await getDb()
    const copy = await readMerchantProductCopy(db, session, path.data.productId, path.data.locale)
    // model text the member has not ticked (after a restore, say): the page shows the tick before the save is tried
    const unticked = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      productCopyNeedsAiCheck(tx, path.data.productId, path.data.locale),
    )
    const needsAiCheck = unticked ? { needsAiCheck: true } : {}
    // 商品存在但尚未保存这一语言的文案，不回退到其他语言或内部名称。
    if (copy === null) return Response.json({ copy: null, ...needsAiCheck }, { headers })
    const { locale, title, description, sellingPoints, applications } = copy
    return Response.json({ copy: { locale, title, description, sellingPoints, applications }, ...needsAiCheck }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}

// 与草稿仓储采用相同的文本约束。标题只检查是否全空白，不能裁剪已读基线或待保存内容。
const text = z.string().refine((value) => !/[\0\uD800-\uDFFF]/u.test(value))
const snapshot = z.strictObject({
  locale: target.shape.locale,
  title: text.refine((value) => value.trim().length > 0),
  description: text.nullable(),
  sellingPoints: z.array(text),
  applications: z.array(text),
})
const edit = z.strictObject({ expected: snapshot.nullable(), next: snapshot, keepListed: z.literal(true).optional(), aiChecked: z.literal(true).optional() })
const firstSaveLimit = 65_536

function invalidBody(status: 413 | 415) {
  return Response.json({ error: 'invalid_input' }, { status, headers })
}

// 按实际收到的字节限制整份请求，不信任 Content-Length，也不拆开解码跨块的 UTF-8 字符。
async function readEdit(request: Request) {
  if (!request.body || request.bodyUsed || request.body.locked) return failure('invalid_input')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(2 * firstSaveLimit)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - size) {
        void reader.cancel().catch(() => {})
        return invalidBody(413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    const parsed = edit.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
    if (!parsed.success) return failure('invalid_input')

    // 首建按实收字节限长。更新为完整基线留出空间，但新文案必须仍能独立首建，
    // 否则保存后可能再也放不下更正时的双份快照。存量基线不截断，仅受整包上限约束。
    const { expected, next } = parsed.data
    if (expected === null && size > firstSaveLimit) return invalidBody(413)
    const firstSave = JSON.stringify({ expected: null, next })
    if (new TextEncoder().encode(firstSave).byteLength > firstSaveLimit) return invalidBody(413)
    return parsed.data
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ productId: string; locale: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    const path = target.safeParse(await params)
    if (!path.success) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return invalidBody(415)

    const body = await readEdit(request)
    if (body instanceof Response) return body
    const { expected, next, keepListed, aiChecked } = body
    const { productId, locale } = path.data
    if (next.locale !== locale || (expected !== null && expected.locale !== locale)) return failure('invalid_input')

    // 模型起草或翻译过的语言，保存前须由成员确认已核对；请求里不带确认就不写。
    if (!aiChecked) {
      const unchecked = await (await getDb())
        .asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => productCopyNeedsAiCheck(tx, productId, locale))
        // 不是本工作区的有效成员：交给下面的保存拒绝（403）；其他错误照常抛出
        .catch((error: unknown) => {
          if (error instanceof Error && error.message.includes('ACTIVE 成员')) return false
          throw error
        })
      if (unchecked) return Response.json({ error: 'invalid_state', reason: 'ai_check_required' }, { status: ERROR_CODES.invalid_state, headers })
    }

    // 不在路由中先读后写；由仓储在同一事务内核权、锁定草稿并比较基线。
    const changed = await saveMerchantDraftProductCopy(await getDb(), session, productId, expected, next, ...(keepListed ? [{ keepListed }] : []))
    if (aiChecked) await (await getDb()).asTenant({ ...session, actor: 'MEMBER' }, (tx) => recordProductCopyCheck(tx, session, productId, locale))
    return Response.json({ changed }, { headers })
  } catch (e) {
    if (isAppError(e)) {
      if (e.code === 'conflict' || e.code === 'invalid_state') return Response.json({ error: e.code }, { status: ERROR_CODES[e.code], headers })
      if (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found') return failure(e.code)
    }
    return failure('external_unavailable')
  }
}
