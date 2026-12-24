import { ERROR_CODES, isAppError, isSiteLocale } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readInquiryFieldInventory } from '@/server/inquiry-field-inventory'
import { saveInquiryDesigner, saveInquiryDesignerSchema } from '@/server/inquiry-form-designer'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const { siteId } = await params
    const query = new URL(request.url).searchParams
    const locale = query.get('locale')
    const after = query.get('after')
    if (!uuid.test(siteId) || !isSiteLocale(locale) || query.size !== (after === null ? 1 : 2) || (after !== null && !uuid.test(after)))
      return failure('invalid_input')
    return Response.json(await readInquiryFieldInventory(await getDb(), session, siteId, locale, after), { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    // asTenant 在执行查询前还会复核在册资格。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request, { maxBytes: 16_384 })
    if (gated instanceof Response) return gated
    const { siteId } = await params
    const parsed = saveInquiryDesignerSchema.safeParse(gated.body)
    if (!uuid.test(siteId) || !parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveInquiryDesigner(await getDb(), gated.session, siteId, parsed.data))
  } catch (e) {
    return mapRouteError(e)
  }
}
