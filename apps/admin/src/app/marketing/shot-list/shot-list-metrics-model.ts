import { z } from 'zod'

export type ShotListWorkbenchLocale = 'zh-CN' | 'en'
export type ShotItemStatus = 'OPEN' | 'FULFILLED' | 'DISMISSED'
export type ShotStatusFilter = 'ALL' | ShotItemStatus
export type TimelineSortOrder = 'asc' | 'desc'

export const SHOT_STATUS_FILTERS: readonly ShotStatusFilter[] = ['ALL', 'OPEN', 'FULFILLED', 'DISMISSED']

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMBEDDED_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const UINT_DECIMAL_RE = /^(0|[1-9][0-9]*)$/

export const shotItemStatusSchema = z.enum(['OPEN', 'FULFILLED', 'DISMISSED'])

export const shotListItemSchema = z.object({
  id: z.string().regex(UUID_RE),
  description: z.string().min(1).max(2000),
  guidance: z.string().max(4000),
  aspectRatio: z.string().min(1).max(32).nullable(),
  status: shotItemStatusSchema,
  createdAt: z.string().min(10).max(64),
  resolvedAt: z.string().min(10).max(64).nullable(),
})

export type ShotListItem = z.infer<typeof shotListItemSchema>

const rawShotListResponseSchema = z.object({
  items: z.array(shotListItemSchema).max(50),
  nextCursor: z.string().regex(UUID_RE).nullable(),
})

const rawShotDismissResponseSchema = z.object({
  item: shotListItemSchema,
})

export const postMetricSnapshotSchema = z.object({
  asOfDate: z.string().regex(DAY_RE),
  reach: z.string().regex(UINT_DECIMAL_RE).nullable(),
  engagements: z.string().regex(UINT_DECIMAL_RE).nullable(),
  clicks: z.string().regex(UINT_DECIMAL_RE).nullable(),
})

export type PostMetricSnapshot = z.infer<typeof postMetricSnapshotSchema>

const rawPostMetricHistoryResponseSchema = z.object({
  snapshots: z
    .array(postMetricSnapshotSchema)
    .max(30)
    .refine((rows) => new Set(rows.map((row) => row.asOfDate)).size === rows.length),
})

export interface MetricDeltaValue {
  raw: string | null
  delta: string | null
  direction: 'up' | 'down' | 'flat' | 'none'
}

export interface EnrichedMetricSnapshot {
  asOfDate: string
  gapDaysFromPrevious: number | null
  reach: MetricDeltaValue
  clicks: MetricDeltaValue
  engagements: MetricDeltaValue
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

export function normalizeUuidInput(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return UUID_RE.test(trimmed) ? trimmed : null
}

export function normalizeShotStatusFilter(raw?: string | null): ShotStatusFilter {
  if (raw === 'OPEN' || raw === 'FULFILLED' || raw === 'DISMISSED') return raw
  return 'ALL'
}

/**
 * 剥离文本中可能夹带的 36 位内部 UUID，防止原始内部主键泄漏至可见 DOM。
 */
export function stripInternalUuids(text: string): string {
  return text.replace(EMBEDDED_UUID_GLOBAL_RE, '[REF]')
}

/**
 * 将合法 36 位 UUID 转为不含连字符分段的 8 位脱敏短码（如 PLAN-11115501），
 * 既能区分同批次序列项，又确保 DOM 文本与属性零 36 位原始 UUID。
 */
export function formatEntityShortRef(uuid: string, prefix: 'PLAN' | 'POST' | 'SHOT'): string {
  const hex = uuid.replace(/-/g, '').toUpperCase()
  if (hex.length < 8) return `${prefix}-REDACTED`
  return `${prefix}-${hex.slice(0, 4)}${hex.slice(-4)}`
}

export function formatUtcDayLabel(isoTimestamp: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(isoTimestamp.trim())
  if (match?.[1]) return match[1]
  const parsed = new Date(isoTimestamp)
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toISOString().slice(0, 10)
}

function sanitizeShotItem(item: ShotListItem): ShotListItem {
  return {
    ...item,
    description: stripInternalUuids(item.description),
    guidance: stripInternalUuids(item.guidance),
    aspectRatio: item.aspectRatio ? stripInternalUuids(item.aspectRatio) : null,
  }
}

export function parseShotListResponse(payload: unknown): { items: ShotListItem[]; nextCursor: string | null } {
  const parsed = rawShotListResponseSchema.parse(payload)
  return {
    items: parsed.items.map(sanitizeShotItem),
    nextCursor: parsed.nextCursor,
  }
}

export function parseShotDismissResponse(payload: unknown): ShotListItem {
  const parsed = rawShotDismissResponseSchema.parse(payload)
  return sanitizeShotItem(parsed.item)
}

export function mergeShotListPage(existing: readonly ShotListItem[], incoming: readonly ShotListItem[]): ShotListItem[] {
  const byId = new Map<string, ShotListItem>()
  const order: string[] = []
  for (const item of existing) {
    if (!byId.has(item.id)) order.push(item.id)
    byId.set(item.id, item)
  }
  for (const item of incoming) {
    if (!byId.has(item.id)) order.push(item.id)
    byId.set(item.id, item)
  }
  return order.flatMap((id) => {
    const found = byId.get(id)
    return found ? [found] : []
  })
}

export function filterShotItemsByStatus(items: readonly ShotListItem[], filter: ShotStatusFilter): ShotListItem[] {
  if (filter === 'ALL') return [...items]
  return items.filter((item) => item.status === filter)
}

export function countShotItemsByStatus(items: readonly ShotListItem[]): Record<ShotStatusFilter, number> {
  const counts: Record<ShotStatusFilter, number> = {
    ALL: items.length,
    OPEN: 0,
    FULFILLED: 0,
    DISMISSED: 0,
  }
  for (const item of items) {
    counts[item.status] += 1
  }
  return counts
}

export function parsePostMetricHistoryResponse(payload: unknown): PostMetricSnapshot[] {
  const parsed = rawPostMetricHistoryResponseSchema.parse(payload)
  return parsed.snapshots
}

function diffUtcDays(earlierDay: string, laterDay: string): number {
  const [y1, m1, d1] = earlierDay.split('-').map(Number)
  const [y2, m2, d2] = laterDay.split('-').map(Number)
  const t1 = Date.UTC(y1 ?? 1970, (m1 ?? 1) - 1, d1 ?? 1)
  const t2 = Date.UTC(y2 ?? 1970, (m2 ?? 1) - 1, d2 ?? 1)
  return Math.round((t2 - t1) / 86_400_000)
}

function computeBigIntMetricDelta(currentRaw: string | null, previousRaw: string | null, hasPreviousSnapshot: boolean): MetricDeltaValue {
  if (currentRaw === null) {
    return { raw: null, delta: null, direction: 'none' }
  }
  if (!hasPreviousSnapshot || previousRaw === null) {
    return { raw: currentRaw, delta: null, direction: 'none' }
  }
  const diff = BigInt(currentRaw) - BigInt(previousRaw)
  if (diff > 0n) {
    return { raw: currentRaw, delta: `+${diff.toString()}`, direction: 'up' }
  }
  if (diff < 0n) {
    return { raw: currentRaw, delta: diff.toString(), direction: 'down' }
  }
  return { raw: currentRaw, delta: '0', direction: 'flat' }
}

/**
 * 按真实存储快照的日期升序计算相邻快照间 64 位 BigInt 精确增量：
 * - 绝不向缺失自然日补 0，仅在 gapDaysFromPrevious > 1 时标出跨日间隔；
 * - 显式 '0' 保留原值，null 保持 null（绝不折算为 0），三项指标互不相加。
 */
export function buildChronologicalMetricTimeline(snapshots: readonly PostMetricSnapshot[], order: TimelineSortOrder = 'asc'): EnrichedMetricSnapshot[] {
  if (snapshots.length === 0) return []
  const chronological = [...snapshots].sort((a, b) => a.asOfDate.localeCompare(b.asOfDate))
  const enriched: EnrichedMetricSnapshot[] = chronological.map((curr, idx) => {
    const prev = idx > 0 ? chronological[idx - 1] : undefined
    const hasPrev = prev !== undefined
    return {
      asOfDate: curr.asOfDate,
      gapDaysFromPrevious: prev ? diffUtcDays(prev.asOfDate, curr.asOfDate) : null,
      reach: computeBigIntMetricDelta(curr.reach, prev?.reach ?? null, hasPrev),
      clicks: computeBigIntMetricDelta(curr.clicks, prev?.clicks ?? null, hasPrev),
      engagements: computeBigIntMetricDelta(curr.engagements, prev?.engagements ?? null, hasPrev),
    }
  })

  return order === 'desc' ? [...enriched].reverse() : enriched
}
