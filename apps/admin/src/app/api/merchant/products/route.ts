import { isAppError } from '@platform/core'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { createMerchantProduct, createProductSchema, listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { listProductImpact } from '@/server/product-impact-pg'
import type { AdminSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const db = await getDb()
    const snapshot = await listMerchantProductsSnapshot(db, session)
    const impact = await listProductImpact(db, session)
    const products = snapshot.products.map((product) => ({ ...product, ...impact.get(product.id) }))
    // 型号与价格页按 `items` 读，目录页按 `products` 读：同一份列表
    return jsonOk({ ...snapshot, products, items: products })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  let session: AdminSession | undefined
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    session = auth.session
    const parsed = createProductSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const product = await createMerchantProduct(await getDb(), auth.session, parsed.data)
    return jsonOk({ product }, 201)
  } catch (error) {
    const specs = isAppError(error) ? (error.details as { unconfirmedSpecs?: string[] } | undefined)?.unconfirmedSpecs : undefined
    if (specs && session) {
      const { merchantNamesOfSpecs } = await import('@/server/spec-names')
      return jsonFailure('conflict', undefined, { reason: 'specs_unconfirmed', specs, specNames: await merchantNamesOfSpecs(await getDb(), session, specs) })
    }
    return mapRouteError(error)
  }
}
