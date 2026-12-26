// A5-04: reads the published price list in effect through a5_public_price_list() (migration 1340).
import { getWwwDb, hasConfiguredWwwDatabase } from './db'

export interface PublicPriceRow {
  kind: 'MODEL' | 'THIRD_PARTY'
  code: string
  unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND' | 'COUNT'
  provider: string | null
  model: string | null
  data_region: string | null
  fee_type: 'X_POST' | 'AGGREGATOR_POST' | 'KYB_CHECK' | 'SMS' | 'WHATSAPP_MESSAGE' | null
  /** USD micros as text */
  input_cost: string | null
  output_cost: string | null
  cached_cost: string | null
  input_price: string | null
  output_price: string | null
  cached_price: string | null
  unit_cost: string | null
  unit_price: string | null
}

export type PublicPriceList =
  | { status: 'published'; version: number; effectiveDate: string; rows: PublicPriceRow[] }
  | { status: 'none' }
  | { status: 'unavailable' }

export async function loadPublicPriceList(): Promise<PublicPriceList> {
  if (!hasConfiguredWwwDatabase()) return { status: 'unavailable' }
  try {
    const db = await getWwwDb()
    const { rows } = await db.asAuth({}, (tx) =>
      tx.query<PublicPriceRow & { version: number; effective_date: string }>(
        `SELECT version, to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS effective_date,
                kind, code, unit, provider, model, data_region, fee_type,
                input_cost_per_mtok_micros::text AS input_cost, output_cost_per_mtok_micros::text AS output_cost,
                cached_cost_per_mtok_micros::text AS cached_cost,
                input_price_per_mtok_micros::text AS input_price, output_price_per_mtok_micros::text AS output_price,
                cached_price_per_mtok_micros::text AS cached_price,
                unit_cost_micros::text AS unit_cost, unit_price_micros::text AS unit_price
           FROM a5_public_price_list()`,
      ),
    )
    const first = rows[0]
    if (!first) return { status: 'none' }
    return { status: 'published', version: first.version, effectiveDate: first.effective_date, rows }
  } catch (error) {
    console.error('public price list unavailable', error)
    return { status: 'unavailable' }
  }
}
