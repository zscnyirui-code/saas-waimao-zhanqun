// F1/F2/F4 社媒连接、周内容计划与媒体守卫 + G1..G4 无 Cookie 隐私统计、爬虫过滤、社媒归因与经营周报。

import { randomUUID } from 'node:crypto'
import { AppError, type FactRecord, isFactUsable, isoDateSchema } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import type { ContentPillar } from '@platform/industry-packs'
import type { ConnectedSocialAccount, GrowthOpsService, PlannedSocialSlot, PrivacyPageviewInput, WeeklyBusinessDigest } from './types.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const DIGEST_DAYS = 7
const HOUR_MS = 60 * 60 * 1000

/** G1-03 常见爬虫、无头浏览器与脚本探针 User-Agent 识别规则 */
const BOT_USER_AGENT_PATTERN =
  /(?:bot|crawl|spider|slurp|mediapartners|headlesschrome|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|go-http-client|ahrefs|semrush|mj12bot|dotbot|bytespider|gptbot|claudebot|bingpreview|lighthouse|pingdom|uptimerobot|statuscake)/i

interface TenantAnalyticsCounters {
  totalVisits: number
  botFilteredCount: number
  totalInquiries: number
  socialAttributedVisits: number
  socialAttributedInquiries: number
}

interface MutableSocialAccount {
  readonly id: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly handle: string
  status: ConnectedSocialAccount['status']
  readonly tokenExpiresAtIso: string
}

interface MutablePlannedSlot {
  readonly slotId: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly pillarCode: string
  readonly sourceFactId: string
  readonly scheduledAtIso: string
  status: PlannedSocialSlot['status']
}

export interface SocialAndAnalyticsState {
  connectSocialAccount(input: { tenantId: string; platform: SocialGatePlatform; handle: string; tokenExpiresAtIso: string }): ConnectedSocialAccount
  disconnectSocialAccount(tenantId: string, accountId: string): { cancelledPlannedPosts: number }
  generateWeeklyContentPlan(input: {
    tenantId: string
    platforms: readonly SocialGatePlatform[]
    pillars: readonly ContentPillar[]
    confirmedFacts: readonly FactRecord[]
    weekStartIso: string
  }): readonly PlannedSocialSlot[]
  validateMediaComposition(input: {
    origin: 'MERCHANT' | 'AI'
    isPrimaryProductImage: boolean
    hasC2paOrAiMetadata: boolean
    hasVisibleOrTextDisclosure: boolean
  }): void
  cancelAllPlannedSlotsForTenant(tenantId: string): number
  recordStorefrontVisit(input: PrivacyPageviewInput): { counted: boolean; setCookieHeader: null }
  recordAttributedInquiry: GrowthOpsService['recordAttributedInquiry']
  buildWeeklyDigest(tenantId: string): WeeklyBusinessDigest
}

function assertNonEmptyText(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new AppError('invalid_input', `${fieldName} must not be empty`)
  }
  return trimmed
}

function toAccountSnapshot(account: MutableSocialAccount): ConnectedSocialAccount {
  return Object.freeze({
    id: account.id,
    tenantId: account.tenantId,
    platform: account.platform,
    handle: account.handle,
    status: account.status,
    tokenExpiresAtIso: account.tokenExpiresAtIso,
  })
}

function toSlotSnapshot(slot: MutablePlannedSlot): PlannedSocialSlot {
  return Object.freeze({
    slotId: slot.slotId,
    tenantId: slot.tenantId,
    platform: slot.platform,
    pillarCode: slot.pillarCode,
    sourceFactId: slot.sourceFactId,
    scheduledAtIso: slot.scheduledAtIso,
    status: slot.status,
  })
}

function isBotUserAgent(userAgent: string): boolean {
  const trimmed = userAgent.trim()
  return trimmed.length === 0 || BOT_USER_AGENT_PATTERN.test(trimmed)
}

function emptyAnalyticsCounters(): TenantAnalyticsCounters {
  return { totalVisits: 0, botFilteredCount: 0, totalInquiries: 0, socialAttributedVisits: 0, socialAttributedInquiries: 0 }
}

/** 创建 F1/F2/F4 社媒运营与 G1..G4 隐私统计状态机 */
export function createSocialAndAnalyticsState(now: () => Date = () => new Date()): SocialAndAnalyticsState {
  const accountsById = new Map<string, MutableSocialAccount>()
  const plannedSlots: MutablePlannedSlot[] = []
  // Seven rotating UTC-date slots per tenant; never retain individual visits or inquiries.
  const analyticsByTenant = new Map<string, Map<number, { day: number; counters: TenantAnalyticsCounters }>>()
  const utcDay = () => Math.floor(now().getTime() / DAY_MS)

  const getOrCreateAnalytics = (tenantId: string, day = utcDay()): TenantAnalyticsCounters => {
    let buckets = analyticsByTenant.get(tenantId)
    if (!buckets) {
      buckets = new Map()
      analyticsByTenant.set(tenantId, buckets)
    }
    const slot = ((day % DIGEST_DAYS) + DIGEST_DAYS) % DIGEST_DAYS
    const existing = buckets.get(slot)
    if (existing?.day === day) return existing.counters
    const counters = emptyAnalyticsCounters()
    buckets.set(slot, { day, counters })
    return counters
  }

  return {
    // F1 社媒账号连接
    connectSocialAccount(input): ConnectedSocialAccount {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const handle = assertNonEmptyText(input.handle, 'handle')
      const tokenExpiresAtMs = Date.parse(input.tokenExpiresAtIso)
      if (Number.isNaN(tokenExpiresAtMs)) {
        throw new AppError('invalid_input', 'tokenExpiresAtIso must be a valid ISO-8601 timestamp')
      }

      const account: MutableSocialAccount = {
        id: randomUUID(),
        tenantId,
        platform: input.platform,
        handle,
        status: 'CONNECTED',
        tokenExpiresAtIso: new Date(tokenExpiresAtMs).toISOString(),
      }
      accountsById.set(account.id, account)
      return toAccountSnapshot(account)
    },

    // F1 断开社媒账号并联动取消该租户该平台全部 PLANNED 排期
    disconnectSocialAccount(tenantId: string, accountId: string): { cancelledPlannedPosts: number } {
      const account = accountsById.get(accountId)
      if (!account || account.tenantId !== tenantId) {
        throw new AppError('not_found', `social account ${accountId} not found for tenant`)
      }

      if (account.status === 'DISCONNECTED') {
        return { cancelledPlannedPosts: 0 }
      }

      account.status = 'DISCONNECTED'
      let cancelledPlannedPosts = 0
      for (const slot of plannedSlots) {
        if (slot.tenantId === tenantId && slot.platform === account.platform && slot.status === 'PLANNED') {
          slot.status = 'CANCELLED'
          cancelledPlannedPosts += 1
        }
      }
      return { cancelledPlannedPosts }
    },

    // F2 基于已确认事实生成周内容计划
    generateWeeklyContentPlan(input): readonly PlannedSocialSlot[] {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      if (input.platforms.length === 0) {
        throw new AppError('invalid_input', 'platforms must contain at least one platform')
      }
      if (input.pillars.length === 0) {
        throw new AppError('invalid_input', 'pillars must contain at least one content pillar')
      }

      const weekStartMs = Date.parse(input.weekStartIso)
      // Date.parse 会把不存在的日期顺延到下月。校验输入写的日历日，而非时区换算后的 UTC 日。
      const calendarDay = /^\s*(\d{4}-\d{2}-\d{2})(?!\d)/.exec(input.weekStartIso)?.[1]
      if (Number.isNaN(weekStartMs) || (calendarDay !== undefined && !isoDateSchema.safeParse(calendarDay).success)) {
        throw new AppError('invalid_input', 'weekStartIso must be a valid ISO-8601 timestamp')
      }

      // F2-01 按生成当天筛选；未来排期日的有效性由发布前复核判断。
      const today = now().toISOString().slice(0, 10)
      const usableFacts = input.confirmedFacts.filter((fact) => isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today))
      if (usableFacts.length === 0) {
        throw new AppError('precondition_failed', 'at least one CONFIRMED fact is required to generate weekly content plan')
      }

      const createdSnapshots: PlannedSocialSlot[] = []
      const slotsPerPlatform = Math.max(input.pillars.length, Math.min(usableFacts.length, 3))

      for (let pIdx = 0; pIdx < input.platforms.length; pIdx += 1) {
        const platform = input.platforms[pIdx]
        if (!platform) continue

        for (let i = 0; i < slotsPerPlatform; i += 1) {
          const pillar = input.pillars[i % input.pillars.length]
          const fact = usableFacts[(pIdx + i) % usableFacts.length]
          if (!pillar || !fact) continue

          const dayOffset = (pIdx + i * input.platforms.length) % 7
          const hourOffset = 9 + (pIdx % 8)
          const scheduledAtIso = new Date(weekStartMs + dayOffset * DAY_MS + hourOffset * HOUR_MS).toISOString()

          const slot: MutablePlannedSlot = {
            slotId: randomUUID(),
            tenantId,
            platform,
            pillarCode: pillar.code,
            sourceFactId: fact.id,
            scheduledAtIso,
            status: 'PLANNED',
          }
          plannedSlots.push(slot)
          createdSnapshots.push(toSlotSnapshot(slot))
        }
      }

      return Object.freeze(createdSnapshots)
    },

    // F4 媒体合规守卫：严禁 AI 生成图作为主商品图（决策 44），AI 媒体必须双标签披露（I5-14）
    validateMediaComposition(input): void {
      if (input.origin !== 'AI') return

      if (input.isPrimaryProductImage) {
        throw new AppError('validation_failed', 'AI-generated images cannot be used as the primary product image')
      }
      if (!input.hasC2paOrAiMetadata || !input.hasVisibleOrTextDisclosure) {
        throw new AppError('validation_failed', 'AI-generated media must include both C2PA/AI metadata and visible or text disclosure')
      }
    },

    cancelAllPlannedSlotsForTenant(tenantId: string): number {
      let cancelled = 0
      for (const slot of plannedSlots) {
        if (slot.tenantId === tenantId && slot.status === 'PLANNED') {
          slot.status = 'CANCELLED'
          cancelled += 1
        }
      }
      return cancelled
    },

    // G1 无 Cookie 隐私站点访问统计与爬虫过滤
    recordStorefrontVisit(input: PrivacyPageviewInput): { counted: boolean; setCookieHeader: null } {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const counters = getOrCreateAnalytics(tenantId)

      if (isBotUserAgent(input.userAgent)) {
        counters.botFilteredCount += 1
        return { counted: false, setCookieHeader: null }
      }

      counters.totalVisits += 1
      if (input.socialPostId && input.socialPostId.trim().length > 0) {
        counters.socialAttributedVisits += 1
      }
      return { counted: true, setCookieHeader: null }
    },

    // G2/G3 询盘与社媒回流归因计数
    recordAttributedInquiry(input): void {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      // 首次受理和异步回执可能跨 UTC 日；过期事件不能覆盖七日环中较新的计数。
      const today = utcDay()
      const day = input.createdAtIso === undefined ? today : Math.floor(Date.parse(input.createdAtIso) / DAY_MS)
      if (!Number.isFinite(day) || day <= today - DIGEST_DAYS || day > today) return
      const counters = getOrCreateAnalytics(tenantId, day)
      counters.totalInquiries += 1
      if (input.socialPostId && input.socialPostId.trim().length > 0) {
        counters.socialAttributedInquiries += 1
      }
    },

    // G4 租户经营周报（按租户完全隔离）
    buildWeeklyDigest(tenantId: string): WeeklyBusinessDigest {
      const today = utcDay()
      const counters = emptyAnalyticsCounters()
      for (const { day, counters: daily } of analyticsByTenant.get(tenantId)?.values() ?? []) {
        if (day <= today - DIGEST_DAYS || day > today) continue
        counters.totalVisits += daily.totalVisits
        counters.botFilteredCount += daily.botFilteredCount
        counters.totalInquiries += daily.totalInquiries
        counters.socialAttributedVisits += daily.socialAttributedVisits
        counters.socialAttributedInquiries += daily.socialAttributedInquiries
      }

      const conversionRateBps = counters.totalVisits === 0 ? 0 : Math.round((counters.totalInquiries / counters.totalVisits) * 10_000)

      return {
        tenantId,
        totalVisits: counters.totalVisits,
        botFilteredCount: counters.botFilteredCount,
        totalInquiries: counters.totalInquiries,
        socialAttributedVisits: counters.socialAttributedVisits,
        socialAttributedInquiries: counters.socialAttributedInquiries,
        conversionRateBps,
      }
    },
  }
}
