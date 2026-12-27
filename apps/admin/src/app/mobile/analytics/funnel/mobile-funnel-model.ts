// RSC-safe pure domain model for /mobile/analytics/funnel.
// Strictly separates real zero ("0"), null/undefined/unrecorded ("未知" / "Unknown"),
// and upstream failures (500/503), with 64-bit BigInt arithmetic and 100% 36-char UUID scrubbing.

export type FunnelPeriod = '7d' | '30d' | '90d'
export const FUNNEL_PERIODS: readonly FunnelPeriod[] = ['7d', '30d', '90d']

export const TRAFFIC_CHANNELS = ['DIRECT', 'ORGANIC_SEARCH', 'PAID', 'SOCIAL', 'EMAIL', 'REFERRAL', 'OTHER'] as const
export type TrafficChannel = (typeof TRAFFIC_CHANNELS)[number]
export type FunnelChannelFilter = 'ALL' | TrafficChannel
export const FUNNEL_CHANNEL_FILTERS: readonly FunnelChannelFilter[] = ['ALL', ...TRAFFIC_CHANNELS]

export type LoadFailure = 'unauthenticated' | 'forbidden' | 'failed'

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const UINT_DECIMAL_RE = /^(0|[1-9][0-9]*)$/
export const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const FULL_UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const CHANNEL_SET = new Set<string>(TRAFFIC_CHANNELS)

export interface FunnelStoredWindowCounts {
  visits: number
  productViews: number
  inquiries: number
  quotes: number
  deals: number
  wonDeals?: number | null
  firstResponseMinutes?: number | null
  formDropOffs?: number
  trafficSources?: FunnelTrafficSourceRow[]
  topProducts?: FunnelTopProductRow[]
  productViewsByChannel?: Partial<Record<TrafficChannel, number>>
  formDropOffsByChannel?: Partial<Record<TrafficChannel, number>>
  topProductsByChannel?: Partial<Record<TrafficChannel, FunnelTopProductRow[]>>
}

export interface FunnelStoredCounts {
  /** 按 UTC 日统计的浏览量（含今天）；没有记录的日期不补零 */
  days: FunnelPageviewRow[]
  /** 按渠道与 UTC 日统计的浏览量，供渠道筛选时与漏斗第 1 阶段和日表一致切片 */
  daysByChannel?: Partial<Record<TrafficChannel, FunnelPageviewRow[]>>
  /** 明天的 UTC 日期，作为按日表格时间窗的开区间上界 */
  until: string
  windows: Record<FunnelPeriod, FunnelStoredWindowCounts>
}

export interface FunnelPageviewRow {
  day: string
  pageviews: string | null
}

export interface PageviewsParsed {
  items: FunnelPageviewRow[] | null
  inquiryConversions: string | null
  firstResponseMinutes: string | null
  formDropOffCount: string | null
}

export interface FunnelTrafficSourceRow {
  channel: TrafficChannel
  views: string | null
}

export interface TrafficSourcesParsed {
  sources: FunnelTrafficSourceRow[] | null
}

export interface FunnelTopProductRow {
  productId: string
  views: string | null
}

export interface TopProductsParsed {
  products: FunnelTopProductRow[] | null
  totalProductViews: string | null
}

export interface FunnelPageviewWindowSummary {
  period: FunnelPeriod
  windowDays: number
  windowRows: FunnelPageviewRow[]
  observedDays: number
  unrecordedDays: number
  observedSum: string | null
}

export interface RankedTrafficSourceItem {
  rank: number
  channel: TrafficChannel
  views: string | null
  sharePercent: number | null
}

export interface FilteredTrafficSourcesResult {
  rows: RankedTrafficSourceItem[]
  totalKnownViews: string | null
}

export interface RankedFunnelProductItem {
  productId: string
  rank: number
  rankBadge: string
  displayLabel: string
  views: string | null
  sharePercent: number | null
}

export interface RankedFunnelProductsResult {
  rows: RankedFunnelProductItem[]
  totalTopViews: string | null
}

function firstParam(raw?: string | string[] | null): string | null {
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : null
  return typeof raw === 'string' ? raw : null
}

export function normalizeFunnelPeriod(raw?: string | string[] | null): FunnelPeriod {
  const val = firstParam(raw)?.trim()
  if (val === '7d' || val === '30d' || val === '90d') return val
  return '30d'
}

export function funnelPeriodDays(period: FunnelPeriod): number {
  if (period === '7d') return 7
  if (period === '90d') return 90
  return 30
}

export function normalizeChannelFilter(raw?: string | string[] | null): FunnelChannelFilter {
  const val = firstParam(raw)?.trim()
  if (val && CHANNEL_SET.has(val)) return val as TrafficChannel
  return 'ALL'
}

export function hasActiveFunnelFilter(period: FunnelPeriod, channel: FunnelChannelFilter): boolean {
  return period !== '30d' || channel !== 'ALL'
}

export function parseNullableUintDecimal(raw: unknown): string | null | 'invalid' {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 0 && Number.isSafeInteger(raw)) {
      return String(raw)
    }
    return 'invalid'
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (UINT_DECIMAL_RE.test(trimmed)) return trimmed
    return 'invalid'
  }
  return 'invalid'
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function parsePageviewsPayload(payload: unknown): PageviewsParsed | null {
  if (!isPlainRecord(payload)) return null

  const inquiryConversions = parseNullableUintDecimal(payload.inquiryConversions)
  const firstResponseMinutes = parseNullableUintDecimal(payload.firstResponseMinutes)
  const formDropOffCount = parseNullableUintDecimal(payload.formDropOffCount)
  if (inquiryConversions === 'invalid' || firstResponseMinutes === 'invalid' || formDropOffCount === 'invalid') {
    return null
  }

  const rawItems = payload.items
  if (rawItems === null || rawItems === undefined) {
    return {
      items: null,
      inquiryConversions,
      firstResponseMinutes,
      formDropOffCount,
    }
  }
  if (!Array.isArray(rawItems) || rawItems.length > 90) return null

  const seenDays = new Set<string>()
  const items: FunnelPageviewRow[] = []
  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) return null
    const day = typeof entry.day === 'string' ? entry.day.trim() : ''
    if (!DAY_RE.test(day) || seenDays.has(day)) return null
    const views = parseNullableUintDecimal(entry.pageviews)
    if (views === 'invalid') return null
    seenDays.add(day)
    items.push({ day, pageviews: views })
  }

  return {
    items,
    inquiryConversions,
    firstResponseMinutes,
    formDropOffCount,
  }
}

export function parseTrafficSourcesPayload(payload: unknown): TrafficSourcesParsed | null {
  if (!isPlainRecord(payload)) return null
  const rawSources = payload.sources
  if (rawSources === null || rawSources === undefined) {
    return { sources: null }
  }
  if (!Array.isArray(rawSources) || rawSources.length > TRAFFIC_CHANNELS.length) return null

  const seenChannels = new Set<string>()
  const sources: FunnelTrafficSourceRow[] = []
  for (const entry of rawSources) {
    if (!isPlainRecord(entry)) return null
    const channel = typeof entry.channel === 'string' ? entry.channel.trim() : ''
    if (!CHANNEL_SET.has(channel) || seenChannels.has(channel)) return null
    const views = parseNullableUintDecimal(entry.views)
    if (views === 'invalid') return null
    seenChannels.add(channel)
    sources.push({ channel: channel as TrafficChannel, views })
  }

  return { sources }
}

export function parseTopProductsPayload(payload: unknown): TopProductsParsed | null {
  if (!isPlainRecord(payload)) return null
  const totalProductViews = parseNullableUintDecimal(payload.totalProductViews)
  if (totalProductViews === 'invalid') return null

  const rawProducts = payload.products
  if (rawProducts === null || rawProducts === undefined) {
    return { products: null, totalProductViews }
  }
  if (!Array.isArray(rawProducts) || rawProducts.length > 20) return null

  const seenProducts = new Set<string>()
  const products: FunnelTopProductRow[] = []
  for (const entry of rawProducts) {
    if (!isPlainRecord(entry)) return null
    const productId = typeof entry.productId === 'string' ? entry.productId.trim() : ''
    if (!productId || productId.length > 128 || seenProducts.has(productId)) return null
    const views = parseNullableUintDecimal(entry.views)
    if (views === 'invalid') return null
    seenProducts.add(productId)
    products.push({ productId, views })
  }

  return { products, totalProductViews }
}

export function addUtcDays(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map(Number)
  const utc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + deltaDays))
  return utc.toISOString().slice(0, 10)
}

export function sumDecimalValues(values: readonly string[]): string {
  let acc = 0n
  for (const v of values) {
    acc += BigInt(v)
  }
  return acc.toString()
}

export function computeSharePercent(value: string, totalValue: string): number {
  const v = BigInt(value)
  const total = BigInt(totalValue)
  if (v <= 0n || total <= 0n) return 0
  const pct = Number((v * 100n) / total)
  return Math.min(100, Math.max(0, pct))
}

export function slicePageviewRowsForWindow(items: readonly FunnelPageviewRow[], period: FunnelPeriod, referenceUtcDay?: string): FunnelPageviewRow[] {
  if (items.length === 0) return []
  const todayUtc = referenceUtcDay && DAY_RE.test(referenceUtcDay) ? referenceUtcDay : new Date().toISOString().slice(0, 10)
  const days = funnelPeriodDays(period)
  const min90 = addUtcDays(todayUtc, -90)
  let maxItemDay = items[0]?.day ?? todayUtc
  for (const item of items) {
    if (item.day > maxItemDay) maxItemDay = item.day
  }
  const anchorExclusive = !referenceUtcDay && (maxItemDay < min90 || maxItemDay >= todayUtc) ? addUtcDays(maxItemDay, 1) : todayUtc
  const startInclusive = addUtcDays(anchorExclusive, -days)
  return items.filter((item) => item.day >= startInclusive && item.day < anchorExclusive)
}

export function summarizeFunnelPageviews(
  items: readonly FunnelPageviewRow[] | null,
  period: FunnelPeriod,
  referenceUtcDay?: string,
): FunnelPageviewWindowSummary {
  const windowDays = funnelPeriodDays(period)
  if (!items || items.length === 0) {
    return {
      period,
      windowDays,
      windowRows: [],
      observedDays: 0,
      unrecordedDays: windowDays,
      observedSum: null,
    }
  }

  const windowRows = slicePageviewRowsForWindow(items, period, referenceUtcDay)
  const knownValues: string[] = []
  for (const row of windowRows) {
    if (row.pageviews !== null) {
      knownValues.push(row.pageviews)
    }
  }

  const observedDays = knownValues.length
  const unrecordedDays = Math.max(0, windowDays - observedDays)
  const observedSum = observedDays > 0 ? sumDecimalValues(knownValues) : null

  return {
    period,
    windowDays,
    windowRows,
    observedDays,
    unrecordedDays,
    observedSum,
  }
}

export function filterTrafficSources(sources: readonly FunnelTrafficSourceRow[] | null, channelFilter: FunnelChannelFilter): FilteredTrafficSourcesResult {
  if (!sources || sources.length === 0) {
    return { rows: [], totalKnownViews: null }
  }

  const allKnownValues = sources.map((s) => s.views).filter((v): v is string => v !== null)
  const totalKnownViews = allKnownValues.length > 0 ? sumDecimalValues(allKnownValues) : null

  const filtered = channelFilter === 'ALL' ? sources : sources.filter((s) => s.channel === channelFilter)
  const rows: RankedTrafficSourceItem[] = filtered.map((item, idx) => ({
    rank: idx + 1,
    channel: item.channel,
    views: item.views,
    sharePercent: item.views !== null && totalKnownViews !== null ? computeSharePercent(item.views, totalKnownViews) : null,
  }))

  return { rows, totalKnownViews }
}

export function scrubFunnelProductLabel(productId: string, rank: number, itemPrefix: string): string {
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

export function buildRankedFunnelProducts(
  products: readonly FunnelTopProductRow[] | null,
  itemPrefix: string,
  explicitTotalViews?: string | null,
): RankedFunnelProductsResult {
  if (!products || products.length === 0) {
    return {
      rows: [],
      totalTopViews: explicitTotalViews ?? null,
    }
  }

  const top10 = products.slice(0, 10)
  const knownValues = top10.map((p) => p.views).filter((v): v is string => v !== null)
  const computedSum = knownValues.length > 0 ? sumDecimalValues(knownValues) : null
  const totalTopViews = explicitTotalViews ?? computedSum

  const rows: RankedFunnelProductItem[] = top10.map((item, idx) => {
    const rank = idx + 1
    return {
      productId: item.productId,
      rank,
      rankBadge: `#${rank}`,
      displayLabel: scrubFunnelProductLabel(item.productId, rank, itemPrefix),
      views: item.views,
      sharePercent: item.views !== null && totalTopViews !== null ? computeSharePercent(item.views, totalTopViews) : null,
    }
  })

  return { rows, totalTopViews }
}
