import { z } from 'zod'

export type WeeklyPeriod = '7d' | '14d' | '30d'
export const WEEKLY_PERIODS: readonly WeeklyPeriod[] = ['7d', '14d', '30d']

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const UINT_DECIMAL_RE = /^(0|[1-9][0-9]*)$/
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

export const recipientItemSchema = z.object({
  userId: z.string().regex(UUID_RE),
})

export type RecipientItem = z.infer<typeof recipientItemSchema>

export const recipientsListResponseSchema = z.object({
  items: z.array(recipientItemSchema).max(50),
  nextCursor: z.string().regex(UUID_RE).nullable(),
})

export const recipientAddResponseSchema = z.object({
  changed: z.boolean(),
})

export function normalizeWeeklyPeriod(raw?: string | null): WeeklyPeriod {
  if (raw === '7d' || raw === '14d' || raw === '30d') return raw
  return '30d'
}

export function periodDays(period: WeeklyPeriod): number {
  if (period === '7d') return 7
  if (period === '14d') return 14
  return 30
}

export function addUtcDays(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map(Number)
  const utc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + deltaDays))
  return utc.toISOString().slice(0, 10)
}

/**
 * 按服务端 UTC 完整归档日口径（[todayUtc - N, todayUtc)）筛选已记录日期；
 * 绝不向缺失日期补 0，保留服务端原始排序与显式 '0' 记录。
 */
export function filterPageviewsByPeriod(items: readonly PageviewItem[], period: WeeklyPeriod, referenceUtcDay?: string): PageviewItem[] {
  if (items.length === 0) return []
  const todayUtc = referenceUtcDay && DAY_RE.test(referenceUtcDay) ? referenceUtcDay : new Date().toISOString().slice(0, 10)
  const days = periodDays(period)
  const min30 = addUtcDays(todayUtc, -30)
  let maxItemDay = items[0]?.day ?? todayUtc
  for (const item of items) {
    if (item.day > maxItemDay) maxItemDay = item.day
  }

  // 若未显式传入参考日且数据落在系统时钟 30 天窗口之外，退化以最新归档日次日作为右开边界
  const anchorExclusive = !referenceUtcDay && (maxItemDay < min30 || maxItemDay >= todayUtc) ? addUtcDays(maxItemDay, 1) : todayUtc
  const startInclusive = addUtcDays(anchorExclusive, -days)

  return items.filter((item) => item.day >= startInclusive && item.day < anchorExclusive)
}

/** 使用 BigInt 精确累加任意 64 位非负整数十进制字符串，不损失精度 */
export function sumDecimalPageviews(items: readonly { pageviews: string }[]): string {
  let acc = 0n
  for (const item of items) {
    acc += BigInt(item.pageviews)
  }
  return acc.toString()
}

/** 使用 BigInt 计算柱状图宽度百分比（0..100），非零值保留最小可见高度 */
export function computeBarPercent(value: string, maxValue: string): number {
  const v = BigInt(value)
  const max = BigInt(maxValue)
  if (v <= 0n || max <= 0n) return 0
  const pct = Number((v * 100n) / max)
  return Math.min(100, Math.max(4, pct))
}

/** 计算窗口内最大单日浏览量（十进制字符串） */
export function maxDecimalPageviews(items: readonly { pageviews: string }[]): string {
  let max = 0n
  for (const item of items) {
    const cur = BigInt(item.pageviews)
    if (cur > max) max = cur
  }
  return max.toString()
}
