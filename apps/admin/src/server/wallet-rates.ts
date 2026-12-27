// The published price list versions a merchant may see: drafts are hidden by row security, costs are never selected.
import type { Tx } from '@platform/db'
import type { WalletRateLineItemInput, WalletRateScheduleVersionInput } from '@/app/wallet/budget-invoice/wallet-budget-invoice-model'

interface Row {
  readonly list_id: string
  readonly version: number
  readonly change_note: string | null
  readonly effective_date: string
  readonly published_date: string
  readonly status: 'active' | 'upcoming' | 'past'
  readonly item_id: string
  readonly kind: 'MODEL' | 'THIRD_PARTY'
  readonly code: string
  readonly unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND' | 'COUNT'
  readonly provider: string | null
  readonly model: string | null
  readonly fee_type: string | null
  readonly input: string | null
  readonly output: string | null
  readonly cached: string | null
  readonly unit_price: string | null
}

const FEES: Record<string, readonly [string, string]> = {
  X_POST: ['X post', 'X 发帖'],
  AGGREGATOR_POST: ['Social post through the aggregator', '聚合通道社媒发帖'],
  KYB_CHECK: ['Business verification check', '企业验证'],
  SMS: ['SMS message', '短信'],
  WHATSAPP_MESSAGE: ['WhatsApp notification', 'WhatsApp 通知'],
}
const UNITS: Record<Row['unit'], readonly [string, string]> = {
  TOKEN: ['per 1M tokens', '每百万 token'],
  IMAGE: ['per image', '每张图片'],
  VIDEO_SECOND: ['per video second', '每秒视频'],
  COUNT: ['each', '每次'],
}
const PARTS = [
  ['input', 'input', '输入'],
  ['output', 'output', '输出'],
  ['cached', 'cached input', '缓存输入'],
  ['unit_price', '', ''],
] as const

export async function readPublishedRateVersions(tx: Tx): Promise<WalletRateScheduleVersionInput[]> {
  const res = await tx.query<Row>(
    `SELECT l.id::text AS list_id, l.version, l.change_note,
            to_char(l.effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS effective_date,
            to_char(l.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS published_date,
            CASE WHEN l.id = a5_price_list_in_effect(now()) THEN 'active'
                 WHEN l.effective_from > now() THEN 'upcoming' ELSE 'past' END AS status,
            i.id::text AS item_id, i.kind, i.code, i.unit, i.provider, i.model, i.fee_type,
            i.input_price_per_mtok_micros::text AS input, i.output_price_per_mtok_micros::text AS output,
            i.cached_price_per_mtok_micros::text AS cached, i.unit_price_micros::text AS unit_price
       FROM price_list l JOIN price_item i ON i.price_list_id = l.id
      WHERE l.status = 'PUBLISHED' AND i.fee_type IS DISTINCT FROM 'KYB_CHECK' -- company verification is free
      ORDER BY l.effective_from, l.version, i.kind, i.code`,
  )
  // Oldest first, so each price is compared with the one the previous version set for the same code.
  const before = new Map<string, bigint>()
  const versions = new Map<string, WalletRateScheduleVersionInput & { items: WalletRateLineItemInput[] }>()
  for (const row of res.rows) {
    let version = versions.get(row.list_id)
    if (!version) {
      version = {
        id: row.list_id,
        version: `v${row.version}`,
        status: row.status,
        effectiveFrom: row.effective_date,
        announcedAt: row.published_date,
        summaryEn: row.change_note ?? '',
        summaryZh: row.change_note ?? '',
        items: [],
      }
      versions.set(row.list_id, version)
    }
    const fee = row.fee_type ? FEES[row.fee_type] : undefined
    const country = row.code.includes(':') ? ` (${row.code.slice(row.code.indexOf(':') + 1).toUpperCase()})` : ''
    const [nameEn, nameZh] = fee ? [`${fee[0]}${country}`, `${fee[1]}${country}`] : [`${row.provider} ${row.model}`, `${row.provider} ${row.model}`]
    for (const [column, partEn, partZh] of PARTS) {
      const value = row[column]
      if (value === null) continue
      const key = `${row.code}:${column}`
      const price = BigInt(value)
      const previous = before.get(key)
      before.set(key, price)
      version.items.push({
        id: `${row.item_id}-${column}`,
        category: row.kind === 'MODEL' ? 'model' : 'third_party',
        titleEn: partEn ? `${nameEn}, ${partEn}` : nameEn,
        titleZh: partZh ? `${nameZh}（${partZh}）` : nameZh,
        unitLabelEn: UNITS[row.unit][0],
        unitLabelZh: UNITS[row.unit][1],
        unitPriceMicros: price.toString(),
        currency: 'USD',
        changeKind: previous === undefined || previous === price ? 'unchanged' : price > previous ? 'increase_30d_notice' : 'decrease_immediate',
      })
    }
  }
  // In force first, then the announced ones by date, then the past ones newest first.
  const all = [...versions.values()]
  return [...all.filter((v) => v.status === 'active'), ...all.filter((v) => v.status === 'upcoming'), ...all.filter((v) => v.status === 'past').reverse()]
}
