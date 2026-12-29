// RSC-safe pure domain model for /analytics/performance (UI-DK-16).
// Enforces G1-05/06 honesty: missing days are unknown (not zero), 64-bit BigInt decimal arithmetic,
// and complete scrubbing of raw 36-character UUIDs from visible product labels.
import { z } from 'zod'

export type PerformancePeriod = '7d' | '14d' | '30d'
export const PERFORMANCE_PERIODS: readonly PerformancePeriod[] = ['7d', '14d', '30d']

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const UINT_DECIMAL_RE = /^(0|[1-9][0-9]*)$/
export const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const FULL_UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

export const pageviewItemSchema = z.object({
  day: z.string().regex(DAY_RE),
  pageviews: z.string().regex(UINT_DECIMAL_RE),
  // Owner-approved 2026-12-28 (B2): today's realtime row is partial.
  partial: z.boolean().optional(),
})

export type PageviewItem = z.infer<typeof pageviewItemSchema>

export const pageviewsResponseSchema = z.object({
  items: z
    .array(pageviewItemSchema)
    .max(31)
    .refine((rows) => new Set(rows.map((row) => row.day)).size === rows.length),
})

export const topProductItemSchema = z.object({
  productId: z.string().min(1).max(128),
  views: z.string().regex(UINT_DECIMAL_RE),
})

export type TopProductItem = z.infer<typeof topProductItemSchema>

export const topProductsResponseSchema = z.object({
  products: z
    .array(topProductItemSchema)
    .max(10)
    .refine((rows) => new Set(rows.map((row) => row.productId)).size === rows.length),
})

export interface PageviewWindowSummary {
  period: PerformancePeriod
  windowDays: number
  observedItems: PageviewItem[]
  observedDays: number
  unrecordedDays: number
  observedSum: string | null
  latestObserved: PageviewItem | null
  maxObservedViews: string
}

export interface RankedProductRow {
  rank: number
  rankBadge: string
  displayLabel: string
  views: string
  sharePercent: number
}

export function normalizePerformancePeriod(raw?: string | null): PerformancePeriod {
  if (raw === '7d' || raw === '14d' || raw === '30d') return raw
  return '30d'
}

export function periodWindowDays(period: PerformancePeriod): number {
  if (period === '7d') return 7
  if (period === '14d') return 14
  return 30
}

export function addUtcDays(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map(Number)
  const utc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + deltaDays))
  return utc.toISOString().slice(0, 10)
}

export function slicePageviewsForWindow(items: readonly PageviewItem[], period: PerformancePeriod, referenceUtcDay?: string): PageviewItem[] {
  if (items.length === 0) return []
  const todayUtc = referenceUtcDay && DAY_RE.test(referenceUtcDay) ? referenceUtcDay : new Date().toISOString().slice(0, 10)
  const days = periodWindowDays(period)
  const min30 = addUtcDays(todayUtc, -30)
  let maxItemDay = items[0]?.day ?? todayUtc
  for (const item of items) {
    if (item.day > maxItemDay) maxItemDay = item.day
  }

  const anchorExclusive = !referenceUtcDay && (maxItemDay < min30 || maxItemDay >= todayUtc) ? addUtcDays(maxItemDay, 1) : todayUtc
  const startInclusive = addUtcDays(anchorExclusive, -days)

  return items.filter((item) => item.day >= startInclusive && item.day < anchorExclusive)
}

export function sumDecimalValues(values: readonly string[]): string {
  let acc = 0n
  for (const v of values) {
    acc += BigInt(v)
  }
  return acc.toString()
}

export function maxDecimalValues(values: readonly string[]): string {
  let max = 0n
  for (const v of values) {
    const cur = BigInt(v)
    if (cur > max) max = cur
  }
  return max.toString()
}

export function computeRelativeBarPercent(value: string, maxValue: string): number {
  const v = BigInt(value)
  const max = BigInt(maxValue)
  if (v <= 0n || max <= 0n) return 0
  const pct = Number((v * 100n) / max)
  return Math.min(100, Math.max(4, pct))
}

export function computeSharePercent(value: string, totalValue: string): number {
  const v = BigInt(value)
  const total = BigInt(totalValue)
  if (v <= 0n || total <= 0n) return 0
  const pct = Number((v * 100n) / total)
  return Math.min(100, Math.max(0, pct))
}

export function summarizePageviewWindow(items: readonly PageviewItem[], period: PerformancePeriod, referenceUtcDay?: string): PageviewWindowSummary {
  const windowDays = periodWindowDays(period)
  const observedItems = slicePageviewsForWindow(items, period, referenceUtcDay)
  const observedDays = observedItems.length
  const unrecordedDays = Math.max(0, windowDays - observedDays)

  if (observedDays === 0) {
    return {
      period,
      windowDays,
      observedItems: [],
      observedDays: 0,
      unrecordedDays: windowDays,
      observedSum: null,
      latestObserved: null,
      maxObservedViews: '0',
    }
  }

  let latest = observedItems[0] ?? null
  for (const item of observedItems) {
    if (!latest || item.day > latest.day) {
      latest = item
    }
  }

  const rawValues = observedItems.map((item) => item.pageviews)
  return {
    period,
    windowDays,
    observedItems,
    observedDays,
    unrecordedDays,
    observedSum: sumDecimalValues(rawValues),
    latestObserved: latest,
    maxObservedViews: maxDecimalValues(rawValues),
  }
}

export function scrubProductDisplayLabel(productId: string, rank: number, itemPrefix: string): string {
  const trimmed = productId.trim()
  if (FULL_UUID_EXACT_RE.test(trimmed)) {
    const shortCode = trimmed.replace(/-/g, '').slice(-6).toUpperCase()
    return `${itemPrefix} · ${shortCode}`
  }
  if (RAW_UUID_TEST_RE.test(trimmed)) {
    const scrubbed = trimmed.replace(RAW_UUID_GLOBAL_RE, (uuid) => uuid.replace(/-/g, '').slice(-6).toUpperCase())
    return scrubbed || `${itemPrefix} #${rank}`
  }
  return trimmed || `${itemPrefix} #${rank}`
}

export function buildRankedProductRows(products: readonly TopProductItem[], itemPrefix: string): { rows: RankedProductRow[]; totalTopViews: string | null } {
  const top10 = products.slice(0, 10)
  if (top10.length === 0) {
    return { rows: [], totalTopViews: null }
  }
  const totalSum = sumDecimalValues(top10.map((p) => p.views))
  const rows: RankedProductRow[] = top10.map((item, idx) => {
    const rank = idx + 1
    return {
      rank,
      rankBadge: `#${rank}`,
      displayLabel: scrubProductDisplayLabel(item.productId, rank, itemPrefix),
      views: item.views,
      sharePercent: computeSharePercent(item.views, totalSum),
    }
  })
  return { rows, totalTopViews: totalSum }
}
