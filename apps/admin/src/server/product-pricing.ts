// B4-05 商品公开价格与有效期：price_tier（TIER / RANGE）加一条已确认的价格事实（valid_until）。
// 公开站点只认挂在已确认、未过期事实上的价格；成本与底价（COST / FLOOR）在这里既不读也不写。
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import {
  formatMinorToInputDecimal,
  PRICE_CONFIG_MODES,
  type PriceConfigMode,
  SUPPORTED_CURRENCIES,
  validateIsoCalendarDate,
} from '@/app/products/variants/variant-price-validity-model'
import type { AdminSession } from '@/server/session'

const PRICE_FACT_KEY = 'public_price'
const minor = z.number().int().positive()

export const pricingSchema = z.strictObject({
  mode: z.enum(PRICE_CONFIG_MODES),
  currency: z.enum(SUPPORTED_CURRENCIES),
  tiers: z.array(z.strictObject({ minQty: z.number().int().positive(), unitPriceMinor: minor })).max(20),
  rangeMinMinor: minor.nullable(),
  rangeMaxMinor: minor.nullable(),
  validUntil: z.string().nullable(),
})
export type PricingInput = z.infer<typeof pricingSchema>

export interface StoredPricing {
  readonly mode: PriceConfigMode
  readonly currency: string
  readonly tiers: readonly { readonly minQty: number; readonly unitPriceMinor: number }[]
  readonly rangeMinMinor: number | null
  readonly rangeMaxMinor: number | null
  readonly validUntil: string | null
}

async function memberCan(tx: Queryable, level: 'read' | 'write'): Promise<boolean> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', $1) AS allowed`, [level])
  return res.rows[0]?.allowed === true
}

async function priceDisplayOf(tx: Queryable, productId: string, lock: boolean): Promise<string> {
  const res = await tx.query<{ price_display: string }>(
    `SELECT price_display FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid${lock ? ' FOR UPDATE' : ''}`,
    [productId],
  )
  const row = res.rows[0]
  if (!row) throw new AppError('not_found', 'product not found')
  return row.price_display
}

async function currentPricing(tx: Queryable, productId: string, priceDisplay: string): Promise<StoredPricing | null> {
  const { rows } = await tx.query<{
    kind: 'TIER' | 'RANGE'
    currency: string
    min_qty: string | number | null
    price_minor: string | number
    price_max_minor: string | number | null
    valid_until: string | null
  }>(
    `SELECT pt.kind, pt.currency, pt.min_qty, pt.price_minor, pt.price_max_minor,
            CASE WHEN f.status IN ('CONFIRMED', 'EXPIRED') THEN f.valid_until::text END AS valid_until
       FROM price_tier pt
       LEFT JOIN fact f ON f.tenant_id = pt.tenant_id AND f.id = pt.fact_id
      WHERE pt.tenant_id = app_tenant_id() AND pt.product_id = $1::uuid AND pt.variant_id IS NULL AND pt.kind IN ('TIER', 'RANGE')
      ORDER BY pt.min_qty, pt.currency`,
    [productId],
  )
  const inquiry = priceDisplay === 'INQUIRY'
  const range = rows.find((row) => row.kind === 'RANGE')
  const first = range ?? rows[0]
  if (!first && !inquiry) return null
  const currency = first?.currency ?? 'USD'
  return {
    mode: inquiry ? 'INQUIRY_ONLY' : range ? 'RANGE_REFERENCE' : 'TIERED_PUBLIC',
    currency,
    tiers: rows
      .filter((row) => row.kind === 'TIER' && row.currency === currency)
      .map((row) => ({ minQty: Number(row.min_qty), unitPriceMinor: Number(row.price_minor) })),
    rangeMinMinor: range ? Number(range.price_minor) : null,
    rangeMaxMinor: range ? Number(range.price_max_minor) : null,
    validUntil: inquiry ? null : (first?.valid_until ?? null),
  }
}

export async function readProductPricing(db: Db, session: AdminSession, productId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if (!(await memberCan(tx, 'read'))) throw new AppError('forbidden', 'insufficient permission to read prices')
    const priceDisplay = await priceDisplayOf(tx, productId, false)
    return { pricing: await currentPricing(tx, productId, priceDisplay), canEdit: await memberCan(tx, 'write') }
  })
}

/** Normalised public price, or invalid_input. Inquiry-only ignores whatever numbers the form still holds. */
function wanted(input: PricingInput, todayIso: string): StoredPricing {
  const none = { currency: input.currency, tiers: [], rangeMinMinor: null, rangeMaxMinor: null, validUntil: null }
  if (input.mode === 'INQUIRY_ONLY') return { ...none, mode: input.mode }
  const bad = () => new AppError('invalid_input', 'invalid price')
  const { validUntil } = input
  const date = validateIsoCalendarDate(validUntil ?? '')
  if (!date.ok || date.isoDate <= todayIso) throw bad()
  if (input.mode === 'TIERED_PUBLIC') {
    const tiers = [...input.tiers].sort((a, b) => a.minQty - b.minQty)
    if (tiers.length === 0 || new Set(tiers.map((t) => t.minQty)).size !== tiers.length) throw bad()
    return { ...none, mode: input.mode, tiers, validUntil: date.isoDate }
  }
  const { rangeMinMinor, rangeMaxMinor } = input
  if (rangeMinMinor === null || rangeMaxMinor === null || rangeMaxMinor < rangeMinMinor) throw bad()
  return { ...none, mode: input.mode, rangeMinMinor, rangeMaxMinor, validUntil: date.isoDate }
}

function factText(p: StoredPricing): string {
  if (p.mode === 'RANGE_REFERENCE') {
    return `${p.currency} ${formatMinorToInputDecimal(p.rangeMinMinor)} - ${formatMinorToInputDecimal(p.rangeMaxMinor)}`
  }
  return `${p.currency} ${p.tiers.map((t) => `${t.minQty}+: ${formatMinorToInputDecimal(t.unitPriceMinor)}`).join('; ')}`
}

const fingerprint = (p: StoredPricing) =>
  JSON.stringify([p.mode, p.currency, p.tiers.map((t) => [t.minQty, t.unitPriceMinor]), p.rangeMinMinor, p.rangeMaxMinor, p.validUntil])

export async function saveProductPricing(db: Db, session: AdminSession, productId: string, input: PricingInput) {
  const next = wanted(input, new Date().toISOString().slice(0, 10))
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await memberCan(tx, 'write'))) throw new AppError('forbidden', 'insufficient permission to change prices')
    const priceDisplay = await priceDisplayOf(tx, productId, true)
    const nextDisplay = next.mode === 'INQUIRY_ONLY' ? 'INQUIRY' : 'AUTO'
    const stored = await currentPricing(tx, productId, priceDisplay)
    const fact = await tx.query<{ id: string }>(
      `SELECT id FROM fact WHERE tenant_id = app_tenant_id() AND subject_type = 'PRODUCT' AND subject_id = $1::uuid
          AND attribute_key = $2 AND status = 'CONFIRMED'`,
      [productId, PRICE_FACT_KEY],
    )
    const previousFactId = fact.rows[0]?.id ?? null
    const unchanged =
      priceDisplay === nextDisplay &&
      (next.mode === 'INQUIRY_ONLY' ? !previousFactId : previousFactId && stored !== null && fingerprint(stored) === fingerprint(next))

    if (!unchanged) {
      // Superseding the fact takes the old price off the public site; the rows stay for the next edit.
      if (previousFactId) await tx.query(`UPDATE fact SET status = 'SUPERSEDED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [previousFactId])
      if (next.mode !== 'INQUIRY_ONLY') {
        const inserted = await tx.query<{ id: string }>(
          `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at, valid_until, supersedes_id)
           VALUES (app_tenant_id(), 'PRODUCT', $1::uuid, $2, $3::jsonb, 'OWNER_INPUT', 'CONFIRMED', app_user_id(), now(), $4::date, $5::uuid)
           RETURNING id`,
          [productId, PRICE_FACT_KEY, JSON.stringify({ t: 'text', text: factText(next) }), next.validUntil, previousFactId],
        )
        const factId = inserted.rows[0]?.id
        await tx.query(
          `DELETE FROM price_tier WHERE tenant_id = app_tenant_id() AND product_id = $1::uuid AND variant_id IS NULL AND kind IN ('TIER', 'RANGE')`,
          [productId],
        )
        const rows =
          next.mode === 'RANGE_REFERENCE'
            ? [['RANGE', null, next.rangeMinMinor, next.rangeMaxMinor]]
            : next.tiers.map((t) => ['TIER', t.minQty, t.unitPriceMinor, null])
        for (const row of rows) {
          await tx.query(
            `INSERT INTO price_tier (tenant_id, product_id, currency, fact_id, kind, min_qty, price_minor, price_max_minor)
             VALUES (app_tenant_id(), $1::uuid, $2, $3::uuid, $4, $5, $6, $7)`,
            [productId, next.currency, factId, ...row],
          )
        }
      }
      if (priceDisplay !== nextDisplay) {
        await tx.query(`UPDATE product SET price_display = $2 WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [productId, nextDisplay])
      }
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), 'product.price.update', 'PRODUCT', $1::uuid, jsonb_build_object('mode', $2::text))`,
        [productId, next.mode],
      )
    }
    return { pricing: await currentPricing(tx, productId, nextDisplay), canEdit: true }
  })
}
