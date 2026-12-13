import { ERROR_CODES, isAppError, OPEN_SITE_LOCALES } from '@platform/core'
import { readMerchantProductCopy } from '@platform/db-repositories/merchant-product-copy'
import { z } from 'zod'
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

    const copy = await readMerchantProductCopy(await getDb(), session, path.data.productId, path.data.locale)
    // 商品存在但尚未保存这一语言的文案，不回退到其他语言或内部名称。
    if (copy === null) return Response.json({ copy: null }, { headers })
    const { locale, title, description, sellingPoints, applications } = copy
    return Response.json({ copy: { locale, title, description, sellingPoints, applications } }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}
