// B2-11：报价单价取自产品公开阶梯价时记下出处（price_tier_id 加价格事实），手填的价仍记 MANUAL。
// 价格改了旧价格档会被删掉（引用置空），source_refs 里的事实编号还在，已有报价的价格不动。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

// 与事实账本一致：已确认且未到 UTC 到期日的价格才可引用。
const usablePrice = `t.kind = 'TIER' AND t.variant_id IS NULL AND f.status = 'CONFIRMED'
  AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)`

export interface StoredQuotePrice {
  readonly priceTierId: string
  readonly productId: string
  readonly productName: string
  readonly currency: string
  readonly minQty: string
  readonly unitPriceMinor: string
}

export async function listStoredQuotePrices(db: Db, session: AdminSession): Promise<StoredQuotePrice[]> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to create quote')
    const r = await tx.query<StoredQuotePrice>(
      `SELECT t.id AS "priceTierId", p.id AS "productId", p.name_zh AS "productName", t.currency,
              trim_scale(t.min_qty)::text AS "minQty", t.price_minor::text AS "unitPriceMinor"
         FROM price_tier t
         JOIN product p ON p.tenant_id = t.tenant_id AND p.id = t.product_id AND p.status = 'ACTIVE'
         JOIN fact f ON f.tenant_id = t.tenant_id AND f.id = t.fact_id
        WHERE t.tenant_id = app_tenant_id() AND ${usablePrice}
        ORDER BY p.name_zh, t.currency, t.min_qty LIMIT 500`,
    )
    return r.rows
  })
}

type Line = { priceTierId?: string | null | undefined; unitPriceMinor?: string | null | undefined; quantity: string }
type Kept = { product_id: string | null; unit_price_minor: string | null; price_tier_id: string | null; source_refs: unknown }

export async function storedLinePriceSources(tx: Tx, quoteId: string): Promise<readonly Kept[]> {
  const r = await tx.query<Kept>(
    `SELECT product_id, unit_price_minor::text AS unit_price_minor, price_tier_id, source_refs
       FROM quote_line WHERE tenant_id = app_tenant_id() AND quote_id = $1::uuid AND source_refs ? 'unitPrice'`,
    [quoteId],
  )
  return r.rows
}

/** quote_line 的 [price_source, price_tier_id, source_refs] */
export async function quoteLinePriceSource(
  tx: Tx,
  line: Line,
  productId: string | null,
  currency: string,
  kept: readonly Kept[] = [],
): Promise<[string | null, string | null, string]> {
  const unitPrice = line.unitPriceMinor ?? null
  if (unitPrice === null) return [null, null, '{}']
  if (productId && line.priceTierId) {
    const found = await tx.query<{ fact_id: string }>(
      `SELECT t.fact_id FROM price_tier t JOIN fact f ON f.tenant_id = t.tenant_id AND f.id = t.fact_id
        WHERE t.tenant_id = app_tenant_id() AND t.id = $1::uuid AND t.product_id = $2::uuid AND t.currency = $3
          AND t.price_minor = $4::bigint AND t.min_qty <= $5::numeric AND ${usablePrice}`,
      [line.priceTierId, productId, currency, unitPrice, line.quantity],
    )
    const factId = found.rows[0]?.fact_id
    if (factId) return ['PRICE_TIER', line.priceTierId, JSON.stringify({ unitPrice: { factId } })]
  }
  const same = kept.find((k) => k.product_id === productId && k.unit_price_minor === unitPrice)
  if (same) return [same.price_tier_id ? 'PRICE_TIER' : 'MANUAL', same.price_tier_id, JSON.stringify(same.source_refs)]
  return ['MANUAL', null, '{}']
}
