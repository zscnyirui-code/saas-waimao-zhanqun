// PKG-33 G1..G4 每日盐 UV 去重、七步转化漏斗、30 天首末次双轨归因与双语经营周报 + I4 租户毛利台账与 I6 四级半夜叫人告警分级路由。

import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type {
  ActionableWeeklyReport,
  CostComponentKind,
  DualTouchAttributionRecord,
  FunnelStepName,
  IncidentKind,
  RoutedAlertDecision,
  SevenStepFunnelReport,
  UnitEconomicsReport,
} from './calendar-analytics-pro.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const ATTRIBUTION_WINDOW_MS = 30 * DAY_MS

const BOT_USER_AGENT_PATTERN =
  /(?:bot|crawl|spider|slurp|mediapartners|headlesschrome|phantomjs|puppeteer|playwright|selenium|curl|wget|python-requests|go-http-client|ahrefs|semrush|mj12bot|dotbot|bytespider|gptbot|claudebot|bingpreview|lighthouse|pingdom|uptimerobot|statuscake)/i

const P1_NIGHT_WAKE_INCIDENTS: ReadonlySet<IncidentKind> = new Set<IncidentKind>([
  'WIDESPREAD_SITE_OUTAGE',
  'INQUIRY_PIPELINE_LOSS',
  'PAYMENT_WEBHOOK_BACKLOG',
  'SUSPECTED_DATA_BREACH',
])

interface DaySaltBucket {
  readonly salt: string
  readonly uvHashes: Set<string>
}

interface StoredTouchpoint {
  readonly channel: string
  readonly country: string
  readonly landingPath: string
  readonly productId: string | null
  readonly socialPostId: string | null
  readonly occurredAtIso: string
  readonly occurredAtMs: number
}

interface TenantFunnelAndGeoState {
  readonly countsByStep: Record<FunnelStepName, number>
  readonly countryVisits: Map<string, number>
  readonly dayBuckets: Map<string, DaySaltBucket>
}

interface TenantEconomicsAccumulator {
  billedRevenueMicrosUsd: number
  rawCostMicrosUsd: number
  readonly breakdownByComponent: Record<CostComponentKind, number>
}

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new AppError('invalid_input', `${fieldName} must not be empty`)
  }
  return trimmed
}

function isBotUserAgent(userAgent: string): boolean {
  const trimmed = userAgent.trim()
  return trimmed.length === 0 || BOT_USER_AGENT_PATTERN.test(trimmed)
}

function createZeroFunnelCounts(): Record<FunnelStepName, number> {
  return {
    SITE_VISIT: 0,
    PRODUCT_VIEW: 0,
    DATASHEET_VIEW: 0,
    AI_CHAT_ENGAGE: 0,
    INQUIRY_FORM_START: 0,
    INQUIRY_SUBMITTED: 0,
    QUOTE_SENT: 0,
  }
}

function createZeroCostBreakdown(): Record<CostComponentKind, number> {
  return {
    MODEL_CALL: 0,
    OCR_PARSE: 0,
    OBJECT_STORAGE: 0,
    CDN_EGRESS: 0,
    SOCIAL_AGGREGATOR: 0,
    EMAIL_SMS: 0,
  }
}

export interface PrivacyFunnelAndEconomicsState {
  recordPrivacyDailySaltPageview(input: {
    readonly tenantId: string
    readonly dayIso: string
    readonly rawVisitorIp: string
    readonly userAgent: string
    readonly pathname: string
    readonly countryCode: string
    readonly channel?: string
    readonly productId?: string | null
    readonly socialPostId?: string | null
  }): { readonly counted: boolean; readonly isNewUniqueVisitorToday: boolean; readonly visitorSessionHash: string }

  rotateSaltAndPurgePreviousDayHashes(tenantId: string, activeDayIso: string): { readonly purgedSaltCount: number }
  recordFunnelStep(tenantId: string, step: FunnelStepName, count?: number): void
  getSevenStepFunnelReport(tenantId: string, dayIso: string): SevenStepFunnelReport

  recordTouchpointForVisitor(input: {
    readonly tenantId: string
    readonly visitorKey: string
    readonly occurredAtIso: string
    readonly channel: string
    readonly country: string
    readonly landingPath: string
    readonly productId?: string | null
    readonly socialPostId?: string | null
  }): void

  attributeInquiryWithin30Days(input: {
    readonly tenantId: string
    readonly inquiryId: string
    readonly visitorKey: string
    readonly inquiryAtIso: string
  }): DualTouchAttributionRecord | null

  generateActionableWeeklyReport(input: { readonly tenantId: string; readonly dayIso: string; readonly locale: 'zh-CN' | 'en' }): ActionableWeeklyReport

  recordTenantCostAndRevenue(input: {
    readonly tenantId: string
    readonly component: CostComponentKind
    readonly rawCostMicrosUsd: number
    readonly billedRevenueMicrosUsd: number
    readonly modelKey?: string
    readonly industryCode?: string
  }): void

  getTenantUnitEconomics(tenantId: string): UnitEconomicsReport
  routePlatformAlert(incidentKind: IncidentKind): RoutedAlertDecision
}

export function createPrivacyFunnelAndEconomicsState(): PrivacyFunnelAndEconomicsState {
  const funnelByTenant = new Map<string, TenantFunnelAndGeoState>()
  const touchpointsByVisitor = new Map<string, StoredTouchpoint[]>()
  const economicsByTenant = new Map<string, TenantEconomicsAccumulator>()

  const getOrCreateTenantFunnel = (tenantId: string): TenantFunnelAndGeoState => {
    const existing = funnelByTenant.get(tenantId)
    if (existing) return existing
    const created: TenantFunnelAndGeoState = {
      countsByStep: createZeroFunnelCounts(),
      countryVisits: new Map<string, number>(),
      dayBuckets: new Map<string, DaySaltBucket>(),
    }
    funnelByTenant.set(tenantId, created)
    return created
  }

  const getOrCreateDayBucket = (state: TenantFunnelAndGeoState, dayIso: string): DaySaltBucket => {
    const existing = state.dayBuckets.get(dayIso)
    if (existing) return existing
    const created: DaySaltBucket = {
      salt: randomUUID(),
      uvHashes: new Set<string>(),
    }
    state.dayBuckets.set(dayIso, created)
    return created
  }

  const getOrCreateEconomics = (tenantId: string): TenantEconomicsAccumulator => {
    const existing = economicsByTenant.get(tenantId)
    if (existing) return existing
    const created: TenantEconomicsAccumulator = {
      billedRevenueMicrosUsd: 0,
      rawCostMicrosUsd: 0,
      breakdownByComponent: createZeroCostBreakdown(),
    }
    economicsByTenant.set(tenantId, created)
    return created
  }

  return {
    recordPrivacyDailySaltPageview(input) {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      const dayIso = assertNonEmpty(input.dayIso, 'dayIso')
      const rawIp = assertNonEmpty(input.rawVisitorIp, 'rawVisitorIp')

      if (isBotUserAgent(input.userAgent)) {
        const botHash = createHash('sha256').update(`bot-filtered|${dayIso}`).digest('hex')
        return {
          counted: false,
          isNewUniqueVisitorToday: false,
          visitorSessionHash: botHash,
        }
      }

      const state = getOrCreateTenantFunnel(tenantId)
      const bucket = getOrCreateDayBucket(state, dayIso)
      const visitorSessionHash = createHash('sha256').update(`${bucket.salt}|${rawIp}|${input.userAgent}`).digest('hex')

      const isNewUniqueVisitorToday = !bucket.uvHashes.has(visitorSessionHash)
      if (isNewUniqueVisitorToday) {
        bucket.uvHashes.add(visitorSessionHash)
      }

      state.countsByStep.SITE_VISIT += 1
      const countryCode = input.countryCode.trim()
      // Validate before case folding so non-ASCII text cannot become a country key.
      if (/^[A-Za-z]{2}$/.test(countryCode)) {
        const country = countryCode.toUpperCase()
        state.countryVisits.set(country, (state.countryVisits.get(country) ?? 0) + 1)
      }

      return {
        counted: true,
        isNewUniqueVisitorToday,
        visitorSessionHash,
      }
    },

    rotateSaltAndPurgePreviousDayHashes(tenantId: string, activeDayIso: string): { readonly purgedSaltCount: number } {
      const cleanTenant = assertNonEmpty(tenantId, 'tenantId')
      const cleanDay = assertNonEmpty(activeDayIso, 'activeDayIso')
      const state = getOrCreateTenantFunnel(cleanTenant)

      let purgedSaltCount = 0
      for (const dayKey of [...state.dayBuckets.keys()]) {
        if (dayKey !== cleanDay) {
          state.dayBuckets.delete(dayKey)
          purgedSaltCount += 1
        }
      }

      getOrCreateDayBucket(state, cleanDay)
      return { purgedSaltCount }
    },

    recordFunnelStep(tenantId: string, step: FunnelStepName, count = 1): void {
      const cleanTenant = assertNonEmpty(tenantId, 'tenantId')
      if (!Number.isFinite(count) || count < 0) {
        throw new AppError('invalid_input', 'funnel step count must be a non-negative number')
      }
      const state = getOrCreateTenantFunnel(cleanTenant)
      state.countsByStep[step] += Math.trunc(count)
    },

    getSevenStepFunnelReport(tenantId: string, dayIso: string): SevenStepFunnelReport {
      const state = funnelByTenant.get(tenantId)
      if (!state) {
        return {
          countsByStep: Object.freeze(createZeroFunnelCounts()),
          uniqueVisitorsToday: 0,
          topCountries: Object.freeze([]),
        }
      }

      const uniqueVisitorsToday = state.dayBuckets.get(dayIso)?.uvHashes.size ?? 0
      const topCountries = [...state.countryVisits.entries()]
        .map(([country, visits]) => Object.freeze({ country, visits }))
        .sort((a, b) => b.visits - a.visits || a.country.localeCompare(b.country))

      return Object.freeze({
        countsByStep: Object.freeze({ ...state.countsByStep }),
        uniqueVisitorsToday,
        topCountries: Object.freeze(topCountries),
      })
    },

    recordTouchpointForVisitor(input): void {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      const visitorKey = assertNonEmpty(input.visitorKey, 'visitorKey')
      const occurredAtMs = Date.parse(input.occurredAtIso)
      if (Number.isNaN(occurredAtMs)) {
        throw new AppError('invalid_input', 'occurredAtIso must be a valid ISO-8601 timestamp')
      }

      const compositeKey = `${tenantId}::${visitorKey}`
      const list = touchpointsByVisitor.get(compositeKey) ?? []
      list.push({
        channel: assertNonEmpty(input.channel, 'channel'),
        country: assertNonEmpty(input.country, 'country'),
        landingPath: assertNonEmpty(input.landingPath, 'landingPath'),
        productId: input.productId ?? null,
        socialPostId: input.socialPostId ?? null,
        occurredAtIso: input.occurredAtIso,
        occurredAtMs,
      })
      touchpointsByVisitor.set(compositeKey, list)
    },

    attributeInquiryWithin30Days(input): DualTouchAttributionRecord | null {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      const inquiryId = assertNonEmpty(input.inquiryId, 'inquiryId')
      const visitorKey = assertNonEmpty(input.visitorKey, 'visitorKey')
      const inquiryAtMs = Date.parse(input.inquiryAtIso)
      if (Number.isNaN(inquiryAtMs)) {
        throw new AppError('invalid_input', 'inquiryAtIso must be a valid ISO-8601 timestamp')
      }

      const compositeKey = `${tenantId}::${visitorKey}`
      const list = touchpointsByVisitor.get(compositeKey) ?? []
      const windowStartMs = inquiryAtMs - ATTRIBUTION_WINDOW_MS

      const valid = list.filter((tp) => tp.occurredAtMs >= windowStartMs && tp.occurredAtMs <= inquiryAtMs).sort((a, b) => a.occurredAtMs - b.occurredAtMs)

      const first = valid[0]
      const last = valid[valid.length - 1]
      if (!first || !last) {
        return null
      }

      const toSnapshot = (tp: StoredTouchpoint) =>
        Object.freeze({
          channel: tp.channel,
          country: tp.country,
          landingPath: tp.landingPath,
          productId: tp.productId,
          socialPostId: tp.socialPostId,
          occurredAtIso: tp.occurredAtIso,
        })

      return Object.freeze({
        inquiryId,
        firstTouch: toSnapshot(first),
        lastTouch: toSnapshot(last),
      })
    },

    generateActionableWeeklyReport(input): ActionableWeeklyReport {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      const funnel = this.getSevenStepFunnelReport(tenantId, input.dayIso)
      const uniqueVisitors = funnel.uniqueVisitorsToday
      const productViews = funnel.countsByStep.PRODUCT_VIEW
      const formStarts = funnel.countsByStep.INQUIRY_FORM_START
      const inquiriesCount = funnel.countsByStep.INQUIRY_SUBMITTED
      const quotesSentCount = funnel.countsByStep.QUOTE_SENT
      const topCountry = funnel.topCountries[0]?.country ?? 'GLOBAL'
      const topVisits = funnel.topCountries[0]?.visits ?? uniqueVisitors

      const formCompletionPct = formStarts === 0 ? 0 : Math.round((inquiriesCount / formStarts) * 100)
      const quoteCoveragePct = inquiriesCount === 0 ? 0 : Math.round((quotesSentCount / inquiriesCount) * 100)

      const recommendations =
        input.locale === 'zh-CN'
          ? [
              Object.freeze({
                code: 'OPTIMIZE_INQUIRY_FORM_FRICTION',
                dataEvidence: `表单开启 ${formStarts} 次，提交询盘 ${inquiriesCount} 次（转化率 ${formCompletionPct}%）`,
                actionText: '精简询盘表单非必填字段，并在热门产品页展示起订量与交期事实以降低弃单率。',
              }),
              Object.freeze({
                code: 'ACCELERATE_QUOTE_CONVERSION',
                dataEvidence: `本期收到询盘 ${inquiriesCount} 条，已发送正式报价 ${quotesSentCount} 份（覆盖率 ${quoteCoveragePct}%）`,
                actionText: '优先跟进未报价买家询盘，借助 AI 报价草稿在 24 小时内完成确认并发送。',
              }),
              Object.freeze({
                code: 'DOUBLE_DOWN_TOP_BUYER_MARKET',
                dataEvidence: `独立访客 ${uniqueVisitors} 人、产品浏览 ${productViews} 次，首要买家来源国 ${topCountry}（${topVisits} 次访问）`,
                actionText: `针对 ${topCountry} 市场买家重点补充规格书与认证案例社媒帖，放大高意向流量转化。`,
              }),
            ]
          : [
              Object.freeze({
                code: 'OPTIMIZE_INQUIRY_FORM_FRICTION',
                dataEvidence: `Inquiry form started ${formStarts} times with ${inquiriesCount} submissions (${formCompletionPct}% completion)`,
                actionText: 'Streamline optional inquiry form fields and highlight verified MOQ and lead-time facts on top product pages.',
              }),
              Object.freeze({
                code: 'ACCELERATE_QUOTE_CONVERSION',
                dataEvidence: `${inquiriesCount} inquiries received and ${quotesSentCount} formal quotes sent (${quoteCoveragePct}% coverage)`,
                actionText: 'Follow up on unquoted buyer inquiries using AI-drafted formal quotes within 24 hours.',
              }),
              Object.freeze({
                code: 'DOUBLE_DOWN_TOP_BUYER_MARKET',
                dataEvidence: `${uniqueVisitors} unique visitors and ${productViews} product views; leading buyer country is ${topCountry} (${topVisits} visits)`,
                actionText: `Schedule localized datasheet and certification social posts tailored to buyers in ${topCountry}.`,
              }),
            ]

      return Object.freeze({
        tenantId,
        locale: input.locale,
        uniqueVisitors,
        inquiriesCount,
        quotesSentCount,
        recommendations: Object.freeze(recommendations),
      })
    },

    recordTenantCostAndRevenue(input): void {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      if (!Number.isFinite(input.rawCostMicrosUsd) || input.rawCostMicrosUsd < 0) {
        throw new AppError('invalid_input', 'rawCostMicrosUsd must be a non-negative number')
      }
      if (!Number.isFinite(input.billedRevenueMicrosUsd) || input.billedRevenueMicrosUsd < 0) {
        throw new AppError('invalid_input', 'billedRevenueMicrosUsd must be a non-negative number')
      }

      const econ = getOrCreateEconomics(tenantId)
      econ.rawCostMicrosUsd += input.rawCostMicrosUsd
      econ.billedRevenueMicrosUsd += input.billedRevenueMicrosUsd
      econ.breakdownByComponent[input.component] += input.rawCostMicrosUsd
    },

    getTenantUnitEconomics(tenantId: string): UnitEconomicsReport {
      const cleanTenant = assertNonEmpty(tenantId, 'tenantId')
      const econ = economicsByTenant.get(cleanTenant)
      if (!econ) {
        return Object.freeze({
          tenantId: cleanTenant,
          billedRevenueMicrosUsd: 0,
          rawCostMicrosUsd: 0,
          grossProfitMicrosUsd: 0,
          grossMarginBps: 0,
          breakdownByComponent: Object.freeze(createZeroCostBreakdown()),
        })
      }

      const grossProfitMicrosUsd = econ.billedRevenueMicrosUsd - econ.rawCostMicrosUsd
      const grossMarginBps = econ.billedRevenueMicrosUsd === 0 ? 0 : Math.round((grossProfitMicrosUsd / econ.billedRevenueMicrosUsd) * 10_000)

      return Object.freeze({
        tenantId: cleanTenant,
        billedRevenueMicrosUsd: econ.billedRevenueMicrosUsd,
        rawCostMicrosUsd: econ.rawCostMicrosUsd,
        grossProfitMicrosUsd,
        grossMarginBps,
        breakdownByComponent: Object.freeze({ ...econ.breakdownByComponent }),
      })
    },

    routePlatformAlert(incidentKind: IncidentKind): RoutedAlertDecision {
      if (P1_NIGHT_WAKE_INCIDENTS.has(incidentKind)) {
        return {
          incidentKind,
          severity: 'P1_PAGE_IMMEDIATELY_24X7',
          wakeOnCallAtNight: true,
        }
      }
      return {
        incidentKind,
        severity: 'P2_BUSINESS_HOURS_QUEUE',
        wakeOnCallAtNight: false,
      }
    },
  }
}
