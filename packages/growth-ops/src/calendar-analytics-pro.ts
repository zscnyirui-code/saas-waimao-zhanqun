// PKG-33（F2/F3 + G1..G4 + I4 + I6）：四周滚动社媒日历（14天产品不重样、<=30%促销上限、目标市场时区、UTM、缺图补拍清单、周一预览与3次退避发布溯源）+ 每日盐UV去重、七步转化漏斗、30天首末次双轨五维归因、3条数据建议周报 + 租户毛利台账与四级半夜叫人告警路由。

import type { AuditSink, FactRecord } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import { createPrivacyFunnelAndEconomicsState } from './privacy-funnel-attribution.ts'
import { createRollingCalendarState } from './rolling-calendar-state.ts'
import type { PlannedSocialSlot } from './types.ts'

// ---------------- F2 四周滚动日历与 F3 发布重试溯源 ----------------

export type RollingPillarKind = 'PRODUCT_SHOWCASE' | 'FACTORY_CRAFT' | 'APPLICATION_CASE' | 'FAQ_KNOWLEDGE' | 'PROMO_OFFER'

export interface RollingCalendarSlot extends PlannedSocialSlot {
  readonly weekIndex: 0 | 1 | 2 | 3
  readonly productId: string | null
  readonly pillarKind: RollingPillarKind
  readonly targetTimezone: string
  readonly utmLandingUrl: string
}

export interface FourWeekCalendarOutput {
  readonly slots: readonly RollingCalendarSlot[]
  readonly promoRatioBps: number
  readonly missingMediaShotList: readonly { readonly productId: string; readonly modelCode: string; readonly suggestionZh: string }[]
  readonly mondayPreviewDigest: {
    readonly weekStartIso: string
    readonly upcomingPostCount: number
    readonly estimatedWalletMicrosUsd: number
    readonly summaryZh: string
    readonly summaryEn: string
  }
}

export interface SocialPublishProvenance {
  readonly slotId: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly externalPostId: string
  readonly attemptsUsed: number
  readonly promptVersion: string
  readonly referencedFactIds: readonly string[]
  readonly standingGrantId: string | null
  readonly publishedAtIso: string
}

// ---------------- G1..G4 每日盐 UV、七步漏斗、双轨五维归因与经营周报 ----------------

export type FunnelStepName = 'SITE_VISIT' | 'PRODUCT_VIEW' | 'DATASHEET_VIEW' | 'AI_CHAT_ENGAGE' | 'INQUIRY_FORM_START' | 'INQUIRY_SUBMITTED' | 'QUOTE_SENT'

export interface SevenStepFunnelReport {
  readonly countsByStep: Readonly<Record<FunnelStepName, number>>
  readonly uniqueVisitorsToday: number
  readonly topCountries: readonly { readonly country: string; readonly visits: number }[]
}

export interface DualTouchAttributionRecord {
  readonly inquiryId: string
  readonly firstTouch: {
    readonly channel: string
    readonly country: string
    readonly landingPath: string
    readonly productId: string | null
    readonly socialPostId: string | null
    readonly occurredAtIso: string
  }
  readonly lastTouch: {
    readonly channel: string
    readonly country: string
    readonly landingPath: string
    readonly productId: string | null
    readonly socialPostId: string | null
    readonly occurredAtIso: string
  }
}

export interface ActionableWeeklyReport {
  readonly tenantId: string
  readonly locale: 'zh-CN' | 'en'
  readonly uniqueVisitors: number
  readonly inquiriesCount: number
  readonly quotesSentCount: number
  readonly recommendations: readonly {
    readonly code: string
    readonly dataEvidence: string
    readonly actionText: string
  }[]
}

// ---------------- I4 单位经济毛利核算与 I6 告警分级 ----------------

export type CostComponentKind = 'MODEL_CALL' | 'OCR_PARSE' | 'OBJECT_STORAGE' | 'CDN_EGRESS' | 'SOCIAL_AGGREGATOR' | 'EMAIL_SMS'

export interface UnitEconomicsReport {
  readonly tenantId: string
  readonly billedRevenueMicrosUsd: number
  readonly rawCostMicrosUsd: number
  readonly grossProfitMicrosUsd: number
  readonly grossMarginBps: number
  readonly breakdownByComponent: Readonly<Record<CostComponentKind, number>>
}

export type IncidentKind =
  | 'WIDESPREAD_SITE_OUTAGE'
  | 'INQUIRY_PIPELINE_LOSS'
  | 'PAYMENT_WEBHOOK_BACKLOG'
  | 'SUSPECTED_DATA_BREACH'
  | 'SINGLE_DOMAIN_SSL_DELAY'
  | 'SOCIAL_POST_RATE_LIMITED'
  | 'TRANSLATION_BATCH_SLOW'

export interface RoutedAlertDecision {
  readonly incidentKind: IncidentKind
  readonly severity: 'P1_PAGE_IMMEDIATELY_24X7' | 'P2_BUSINESS_HOURS_QUEUE'
  readonly wakeOnCallAtNight: boolean
}

export interface GrowthCalendarAndAnalyticsPro {
  // F2 / F3
  generateFourWeekRollingCalendar(input: {
    readonly tenantId: string
    readonly startMondayIso: string
    readonly targetMarketTimezone: string
    readonly storefrontBaseUrl: string
    readonly platformFrequenciesPerWeek: Readonly<Partial<Record<SocialGatePlatform, number>>>
    readonly products: readonly {
      readonly productId: string
      readonly modelCode: string
      readonly hasPublishableMedia: boolean
      readonly confirmedFactId: string
    }[]
    readonly companyConfirmedFacts: readonly FactRecord[]
  }): FourWeekCalendarOutput
  publishSlotWithRetryAndProvenance(input: {
    readonly slot: RollingCalendarSlot
    readonly promptVersion: string
    readonly standingGrantId: string | null
    readonly publisherFn: (attempt: number) => Promise<{ readonly externalPostId: string }>
  }): Promise<SocialPublishProvenance>
  listPublishProvenance(tenantId: string): readonly SocialPublishProvenance[]

  // G1..G4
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

  // I4 / I6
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

export function createGrowthCalendarAndAnalyticsPro(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): GrowthCalendarAndAnalyticsPro {
  const calendarState = createRollingCalendarState(opts)
  const analyticsState = createPrivacyFunnelAndEconomicsState()

  return {
    // F2 / F3
    generateFourWeekRollingCalendar: calendarState.generateFourWeekRollingCalendar,
    publishSlotWithRetryAndProvenance: calendarState.publishSlotWithRetryAndProvenance,
    listPublishProvenance: calendarState.listPublishProvenance,

    // G1..G4
    recordPrivacyDailySaltPageview: analyticsState.recordPrivacyDailySaltPageview,
    rotateSaltAndPurgePreviousDayHashes: analyticsState.rotateSaltAndPurgePreviousDayHashes,
    recordFunnelStep: analyticsState.recordFunnelStep,
    getSevenStepFunnelReport: analyticsState.getSevenStepFunnelReport,
    recordTouchpointForVisitor: analyticsState.recordTouchpointForVisitor,
    attributeInquiryWithin30Days: analyticsState.attributeInquiryWithin30Days,
    generateActionableWeeklyReport: (input) => analyticsState.generateActionableWeeklyReport(input),

    // I4 / I6
    recordTenantCostAndRevenue: analyticsState.recordTenantCostAndRevenue,
    getTenantUnitEconomics: analyticsState.getTenantUnitEconomics,
    routePlatformAlert: analyticsState.routePlatformAlert,
  }
}
