import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { readMerchantProductDetail } from '@platform/db-repositories/merchant-product-detail'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { deleteMerchantProductInPg } from '@/server/product-delete-pg'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const target = z.object({ productId: z.guid() })

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  extra?: Readonly<Record<string, unknown>>,
) {
  return Response.json({ code, error: code, ...(extra ?? {}) }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')
    const path = target.safeParse(await params)
    if (!path.success) return failure('invalid_input')

    // 只投影商户主数据；这里的商品状态不代表买家可见性。
    const { id, categoryId, sku, modelNo, nameZh, slug, status } = await readMerchantProductDetail(await getDb(), session, path.data.productId)
    return Response.json({ id, categoryId, sku, modelNo, nameZh, slug, status }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')

    const path = target.safeParse(await params)
    if (!path.success) return failure('invalid_input')

    const result = await deleteMerchantProductInPg(await getDb(), session, path.data.productId)
    if (!result.ok) {
      return failure(result.code, result.reason ? { reason: result.reason } : undefined)
    }

    return Response.json({ ok: true, deletedId: result.deletedId }, { status: 200, headers })
  } catch (e) {
    if (
      isAppError(e) &&
      (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found' || e.code === 'conflict')
    ) {
      return failure(e.code)
    }
    const pgCode = (e as { code?: unknown } | null)?.code
    if (pgCode === '42501') return failure('forbidden')
    if (pgCode === '23503' || pgCode === '23505') return failure('conflict')
    return failure('external_unavailable')
  }
}
