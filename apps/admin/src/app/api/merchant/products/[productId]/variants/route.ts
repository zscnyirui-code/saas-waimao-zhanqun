import { ERROR_CODES, isAppError } from '@platform/core'
import { listMerchantProductVariants } from '@platform/db-repositories/merchant-product-variants'
import { z } from 'zod'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createMerchantProductVariant, variantSchema } from '@/server/product-variant-write'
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

    const { items, nextCursor } = await listMerchantProductVariants(await getDb(), session, input.data.productId, input.data.after)
    // 保留仓储按 sortOrder、id 的排序和游标；规格组合仅供商户核对，不是已确认的公开事实。
    const variants = items.map(({ id, modelNo, sku, optionValues, sortOrder }) => ({ id, modelNo, sku, optionValues, sortOrder }))
    return Response.json({ items: variants, nextCursor }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId } = await params
    if (!isValidUuid(productId)) return jsonFailure('not_found')
    const parsed = variantSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await createMerchantProductVariant(await getDb(), auth.session, productId, parsed.data), 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
