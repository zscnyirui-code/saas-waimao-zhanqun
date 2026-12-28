// What one usage charge shows, the same for the ledger page and the CSV export: every part of the token count with its
// rate, so that the amount adds up, the exchange rate used, who started it and whether it failed or was blocked.
import { toBigIntSafe } from '@/app/api/wallet/_shared'

/** Extra columns for a query over `usage_charge u`, with USAGE_DETAIL_JOINS */
export const USAGE_DETAIL_COLUMNS = `u.input_tokens::text AS input_tokens, u.output_tokens::text AS output_tokens,
  u.cached_tokens::text AS cached_tokens, u.quantity::text AS quantity, u.price_micros::text AS price_micros,
  trim_scale(u.fx_rate)::text AS fx_rate, coalesce(who.display_name, who.email) AS member_name, u.is_blocked,
  coalesce(mc.status IN ('ERROR', 'TIMEOUT'), false) AS is_failed,
  -- the usage was worth more than the hold allowed: the cost charged is below tokens times the listed supplier cost
  coalesce(u.charge_kind = 'MODEL' AND u.cost_micros < (u.input_tokens * ci.input_cost_per_mtok_micros
    + u.output_tokens * ci.output_cost_per_mtok_micros
    + u.cached_tokens * coalesce(ci.cached_cost_per_mtok_micros, ci.input_cost_per_mtok_micros) + 999999) / 1000000, false) AS is_capped`

export const USAGE_DETAIL_JOINS = `LEFT JOIN user_account who ON who.id = u.user_id
  LEFT JOIN model_call mc ON mc.tenant_id = u.tenant_id AND mc.id = u.model_call_id
  LEFT JOIN price_item ci ON ci.id = u.price_item_id`

export interface UsageDetailRow {
  input_tokens: string
  output_tokens: string
  cached_tokens: string
  quantity: string
  price_micros: string
  fx_rate: string | null
  member_name: string | null
  is_blocked: boolean
  is_failed: boolean
  is_capped: boolean
  input_price: string | null
  output_price: string | null
  cached_price: string | null
}

/** Prices are in US dollars, up to 6 decimals */
function usd(micros: bigint): string {
  const fraction = String(micros % 1_000_000n)
    .padStart(6, '0')
    .replace(/0{1,4}$/, '')
  return `USD ${micros / 1_000_000n}.${fraction}`
}

export function unitPriceLabel(row: UsageDetailRow): string {
  const label = listedPrice(row)
  return row.is_capped ? `${label} (capped: charged less than tokens at this price)` : label
}

function listedPrice(row: UsageDetailRow): string {
  if (row.input_price !== null && row.output_price !== null) {
    const parts = [`${usd(toBigIntSafe(row.input_price))} / 1M input`, `${usd(toBigIntSafe(row.output_price))} / 1M output`]
    // without its own cached price, cached input is charged at the input price
    if (toBigIntSafe(row.cached_tokens) > 0n) parts.push(`${usd(toBigIntSafe(row.cached_price ?? row.input_price))} / 1M cached`)
    return parts.join(' · ')
  }
  const quantity = toBigIntSafe(row.quantity)
  return quantity > 0n ? `${usd(toBigIntSafe(row.price_micros) / quantity)} × ${quantity}` : ''
}
