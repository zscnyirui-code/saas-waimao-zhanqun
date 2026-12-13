// PKG-37：F1/F4 社媒前置检查、四比例图文卡片程序排版、多图轮播、15-30s 视频合成清单与正版音乐库守卫 + G2/G3/G4 流失诊断、社媒效果回写与多语定时周报 + I1/I2/I5/I6/J5 运营台 360 全景、五队列、FeatureFlag、侵权反通知、数据地图、子处理方、法定时限泄露倒计时、security.txt 与季度开源复查台账。

import type { AdminLocale, AuditSink } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import { createMediaStudioAnalyticsPart } from './media-studio-impl.ts'
import { createOpsGovernancePanoramaPart } from './ops-panorama-impl.ts'

export type CardAspectRatio = '1:1' | '4:5' | '16:9' | '9:16'

export interface SocialReportStat<Clicks extends number | null> {
  readonly platform: SocialGatePlatform
  readonly posts: number
  readonly clicks: Clicks
  readonly inquiries: number
}

interface SocialReport<Clicks extends number | null> {
  readonly rows: readonly (SocialReportStat<Clicks> & { readonly apiMetricGapNote: string | null })[]
}

export interface ProgrammaticSocialCard {
  readonly ratio: CardAspectRatio
  readonly widthPx: number
  readonly heightPx: number
  readonly svgMarkup: string
}

export interface SlideshowVideoTimeline {
  readonly durationSec: number
  readonly ratio: '9:16' | '16:9' | '1:1'
  readonly trackLicenseVerified: true
  readonly trackId: string
  readonly scenes: readonly { readonly index: number; readonly assetId: string; readonly startSec: number; readonly endSec: number; readonly caption: string }[]
}

export interface VideoGenerationProviderAdapter {
  readonly providerCode: string
  renderVideoJob(input: { readonly prompt: string; readonly durationSec: number }): Promise<{ readonly externalJobId: string; readonly outputUrl: string }>
}

export interface Tenant360PanoramaView {
  readonly tenantId: string
  readonly status: 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'FROZEN'
  readonly trustLevel: 'T0' | 'T1' | 'T2'
  readonly walletAvailableMicros: number
  readonly restrictedModelEligible: boolean
  readonly failedWorkflowCount: number
  readonly displayTimeZone: 'Asia/Kuala_Lumpur'
}

export type OpsQueueName = 'KYB_REVIEW' | 'PAYMENT_RISK' | 'ABUSE_REPORTS' | 'BILLING_DISPUTES' | 'COMPLIANCE_DSR'

export interface IpTakedownCase {
  readonly caseId: string
  readonly tenantId: string
  readonly targetPageRoute: string
  readonly claimKind: 'COPYRIGHT' | 'TRADEMARK'
  readonly status: 'PAGE_TAKEN_DOWN' | 'COUNTER_NOTICE_FILED' | 'RESTORED' | 'PERMANENTLY_REMOVED'
}

export interface DataBreachIncidentTimer {
  readonly incidentId: string
  readonly discoveredAtIso: string
  readonly affectedJurisdictions: readonly ('MY' | 'SG' | 'VN')[]
  readonly deadlinesByJurisdiction: Readonly<Record<string, { readonly authorityDeadlineIso: string; readonly hoursAllowed: number }>>
  readonly overdueJurisdictions: readonly string[]
}

export interface MediaStudioAndOpsPanoramaSuite {
  // F1-04 / F1-05 社媒发帖前置权限检查与账号令牌/限流健康监控
  evaluateSocialAccountHealth(input: {
    readonly platform: SocialGatePlatform
    readonly grantedScopes: readonly string[]
    readonly requiredScopes: readonly string[]
    readonly tokenExpiresAtIso: string
    readonly nowIso: string
    readonly recent429Count: number
  }): {
    readonly publishReady: boolean
    readonly missingScopes: readonly string[]
    readonly tokenExpiringSoon: boolean
    readonly rateLimitedWarning: boolean
  }

  // F4-01..05, 10 四比例程序排版图文卡片、2-10 图轮播帖、15-30s 视频时间轴（正版免版税音乐库硬校验）与可替换视频供应商接口
  renderProgrammaticSocialCards(input: {
    readonly headline: string
    readonly specHighlight: string
    readonly brandName: string
    readonly primaryHex: string
    readonly ratios: readonly CardAspectRatio[]
  }): readonly ProgrammaticSocialCard[]
  assembleCarouselPost(input: { readonly slideAssetIds: readonly string[]; readonly captions: readonly string[] }): {
    readonly slideCount: number
    readonly slides: readonly { readonly assetId: string; readonly caption: string }[]
  }
  buildSlideshowVideoTimeline(input: {
    readonly slideAssetIds: readonly string[]
    readonly captions: readonly string[]
    readonly durationSec: number
    readonly ratio: '9:16' | '16:9' | '1:1'
    readonly selectedMusicTrackId: string
  }): SlideshowVideoTimeline
  setVideoGenerationProvider(adapter: VideoGenerationProviderAdapter): void
  generateShortClipViaAdapter(input: {
    readonly prompt: string
    readonly durationSec: number
  }): Promise<{ readonly providerCode: string; readonly externalJobId: string; readonly outputUrl: string }>

  // G2-05 流失节点诊断 + G3-03..05 社媒效果回写下周支柱权重/跨平台对比与接口缺口说明 + G4-04/05 按成员偏好语言发周报
  diagnoseFunnelDropoff(input: {
    readonly pageBounceRatesBps: Readonly<Record<string, number>>
    readonly formStarts: number
    readonly formSubmits: number
  }): readonly { readonly kind: 'HIGH_BOUNCE_PAGE' | 'FORM_ABANDONMENT_SPIKE'; readonly target: string; readonly suggestionZh: string }[]
  rebalanceNextWeekPillarsFromPerformance(input: {
    readonly baseWeightsBps: Readonly<Record<string, number>>
    readonly inquiriesByPillar: Readonly<Record<string, number>>
  }): Readonly<Record<string, number>>
  // Numeric-only callers retain their original return type.
  buildCrossPlatformSocialReport(input: { readonly stats: readonly SocialReportStat<number>[] }): SocialReport<number>
  buildCrossPlatformSocialReport(input: { readonly stats: readonly SocialReportStat<number | null>[] }): SocialReport<number | null>
  formatScheduledWeeklyDigestDelivery(input: {
    readonly tenantId: string
    readonly memberEmail: string
    readonly preferredLocale: AdminLocale
    readonly visits: number
    readonly inquiries: number
  }): { readonly to: string; readonly locale: AdminLocale; readonly subject: string; readonly bodyText: string }

  // I1-01/02/04/05/07 运营台租户 360 全景、五大待办队列（吉隆坡时区）、Feature Flag、模型端点动态启停与定向站内公告
  upsertTenantPanoramaSnapshot(snapshot: Omit<Tenant360PanoramaView, 'displayTimeZone'>): Tenant360PanoramaView
  searchTenantPanorama(query: string): readonly Tenant360PanoramaView[]
  enqueueOpsWorkItem(input: {
    readonly queue: OpsQueueName
    readonly itemId: string
    readonly tenantId: string
    readonly summaryZh: string
    readonly createdAtIso: string
  }): void
  listOpsQueueInKlTime(
    queue: OpsQueueName,
  ): readonly { readonly itemId: string; readonly tenantId: string; readonly summaryZh: string; readonly klLocalTime: string }[]
  upsertFeatureFlag(input: {
    readonly flagKey: string
    readonly enabledGlobally?: boolean
    readonly allowedTenants?: readonly string[]
    readonly allowedIndustries?: readonly string[]
    readonly rolloutPercentage?: number
  }): void
  isFeatureEnabled(input: { readonly flagKey: string; readonly tenantId: string; readonly industryCode?: string }): boolean
  setOpsModelEndpointControl(input: { readonly endpointKey: string; readonly enabled: boolean; readonly dailyCapMicrosUsd: number }): void
  setOpsTenantRestrictedEligibility(input: { readonly tenantId: string; readonly provider: string; readonly eligible: boolean }): void
  getOpsModelEndpointControl(endpointKey: string): { readonly enabled: boolean; readonly dailyCapMicrosUsd: number } | null
  isOpsTenantEligibleForProvider(tenantId: string, provider: string): boolean
  publishMerchantAnnouncement(input: { readonly id: string; readonly titleZh: string; readonly targetIndustries?: readonly string[] }): void
  listAnnouncementsForTenant(industryCode: string): readonly { readonly id: string; readonly titleZh: string }[]

  // I2-04 版权/商标侵权单页下线与反通知（Counter-Notice）流转 + I2-08 官方执法协查登记
  fileIpInfringementTakedown(input: {
    readonly tenantId: string
    readonly targetPageRoute: string
    readonly claimKind: 'COPYRIGHT' | 'TRADEMARK'
    readonly claimantName: string
  }): IpTakedownCase
  submitMerchantCounterNotice(input: { readonly caseId: string; readonly statement: string }): IpTakedownCase
  resolveIpTakedownCase(input: { readonly caseId: string; readonly decision: 'RESTORE_PAGE' | 'PERMANENT_REMOVE' }): IpTakedownCase
  registerLawEnforcementRequest(input: { readonly authorityName: string; readonly legalDocumentRef: string; readonly targetTenantId: string }): {
    readonly recordId: string
    readonly loggedAtIso: string
  }

  // I5-02 数据地图、I5-03 公开子处理方与提前30天通知、I5-05 马(72h)/新(3d)/越(72h)数据泄露法定时限倒计时、I6-10 security.txt、J5-13 季度开源复查台账
  upsertDataMapEntry(entry: {
    readonly dataCategory: string
    readonly purpose: string
    readonly legalBasis: string
    readonly storageRegion: string
    readonly retentionMonths: number
  }): void
  listDataMapEntries(): readonly { readonly dataCategory: string; readonly purpose: string; readonly storageRegion: string; readonly retentionMonths: number }[]
  proposeSubprocessorAddition(input: {
    readonly vendorName: string
    readonly serviceRole: string
    readonly dataRegion: string
    readonly announcedAtIso: string
    readonly effectiveAtIso: string
  }): void
  listSubprocessors(): readonly { readonly vendorName: string; readonly serviceRole: string; readonly dataRegion: string }[]
  openDataBreachCountdown(input: {
    readonly discoveredAtIso: string
    readonly currentNowIso: string
    readonly affectedJurisdictions: readonly ('MY' | 'SG' | 'VN')[]
  }): DataBreachIncidentTimer
  renderWellKnownSecurityTxt(input: { readonly securityEmail: string; readonly canonicalUrl: string; readonly expiresIso: string }): string
  recordQuarterlyOssReview(input: {
    readonly componentName: string
    readonly quarter: string
    readonly currentLicense: string
    readonly licenseChangedToRestricted: boolean
    readonly unpatchedCriticalCveCount: number
  }): { readonly approvedToKeep: boolean; readonly actionRequired: string | null }
}

export function createMediaStudioAndOpsPanoramaSuite(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): MediaStudioAndOpsPanoramaSuite {
  const mediaAndAnalytics = createMediaStudioAnalyticsPart()
  const opsAndGovernance = createOpsGovernancePanoramaPart(opts)

  return {
    ...mediaAndAnalytics,
    ...opsAndGovernance,
  }
}
