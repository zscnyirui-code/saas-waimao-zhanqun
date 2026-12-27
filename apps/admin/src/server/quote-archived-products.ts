// 归档停产（status = DISCONTINUED）的产品不能进新的报价行（所有者决定）。新建、改行、复制三条写入路径都经这里。
import { AppError, isAppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { NO_STORE_HEADERS } from './api-http'

/** `keptFrom`：正在重存的报价，它原有的行照样保留 */
export async function refuseArchivedProducts(tx: Tx, productIds: readonly (string | null | undefined)[], keptFrom?: string): Promise<void> {
  const ids = productIds.filter((id): id is string => Boolean(id)).map((id) => id.toLowerCase())
  if (ids.length === 0) return
  const found = await tx.query<{ id: string; name: string; status: string; kept: number }>(
    `SELECT p.id, p.name_zh AS name, p.status,
            (SELECT count(*)::int FROM quote_line l WHERE l.tenant_id = p.tenant_id AND l.product_id = p.id AND l.quote_id = $2::uuid) AS kept
       FROM product p WHERE p.tenant_id = app_tenant_id() AND p.id = ANY($1::uuid[])`,
    [ids, keptFrom ?? null],
  )
  // Another workspace's product reads the same as one that does not exist.
  if (found.rows.length < new Set(ids).size) throw new AppError('validation_failed', 'product not found')
  const added = found.rows.filter((p) => p.status === 'DISCONTINUED' && ids.filter((id) => id === p.id).length > p.kept).map((p) => p.name)
  if (added.length === 0) return
  throw new AppError('validation_failed', `Archived products cannot be added to a quote: ${added.join(', ')}`, {
    reason: 'product_archived',
    products: added,
  })
}

/** 报价路由的 422 回应；不是这条拒绝时返回 null */
export function archivedProductResponse(error: unknown): Response | null {
  if (!isAppError(error)) return null
  const details = error.details as { reason?: unknown; products?: unknown } | undefined
  if (details?.reason !== 'product_archived') return null
  return Response.json(
    { code: 'product_archived', error: 'product_archived', message: error.message, products: details.products },
    { status: error.status, headers: NO_STORE_HEADERS },
  )
}
