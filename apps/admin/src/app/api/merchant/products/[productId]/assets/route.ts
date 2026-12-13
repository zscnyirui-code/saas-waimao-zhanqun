import { ERROR_CODES, isAppError } from '@platform/core'
import { listMerchantProductAssetLinks } from '@platform/db-repositories/merchant-product-asset-links'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const target = z.object({ productId: z.guid(), after: z.guid().nullable() })

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const query = new URL(request.url).searchParams
    const after = query.get('after')
    if (query.size !== (after === null ? 0 : 1)) return failure('invalid_input')
    const input = target.safeParse({ productId: (await params).productId, after })
    if (!input.success) return failure('invalid_input')

    const { items, nextCursor } = await listMerchantProductAssetLinks(await getDb(), session, input.data.productId, input.data.after)
    // confirmed 仅表示该商品与素材的关联已确认，不表明素材可以公开或下载。
    const links = items.map(({ assetId, variantId, role, sortOrder, confirmed }) => ({ assetId, variantId, role, sortOrder, confirmed }))
    return Response.json({ items: links, nextCursor }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}
