// B4-13：把较早版本的内容恢复成一个新版本。核权、锁定与版本号比对都在仓储的同一事务里。
import { restoreMerchantProductRevision } from '@platform/db-repositories/merchant-product-copy-write'
import { z } from 'zod'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const body = z.strictObject({ revision: z.int().positive(), expectedRevision: z.int().positive() })

export async function POST(request: Request, { params }: { params: Promise<{ productId: string }> }): Promise<Response> {
  const auth = await requireJsonMutationSession(request)
  if (auth instanceof Response) return auth
  const { productId } = await params
  const parsed = body.safeParse(auth.body)
  if (!isValidUuid(productId) || !parsed.success) return jsonFailure('invalid_input')
  try {
    return jsonOk(await restoreMerchantProductRevision(await getDb(), auth.session, productId, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
