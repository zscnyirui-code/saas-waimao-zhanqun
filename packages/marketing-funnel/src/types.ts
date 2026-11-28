// I7 平台官网自举（官网用本平台搭建，中英双语，决策 25 暂不开越南文）+ I7-04 注册获客漏斗 + 租户合规可移植数据包导出契约。

import type { AuditSink, TenantContext } from '@platform/core'
import type { GrowthOpsService } from '@platform/growth-ops'
import type { CompiledReleaseArtifact, PerformanceBudgetAudit, SiteSpec } from '@platform/renderer'

export type OfficialSiteLocale = 'zh-CN' | 'en'

export const OFFICIAL_PLATFORM_ROUTES = ['/', '/features', '/pricing', '/cases-lighting', '/cases-small-appliance', '/templates', '/docs', '/signup'] as const

export type OfficialPlatformRoute = (typeof OFFICIAL_PLATFORM_ROUTES)[number]

export interface AcquisitionTouchInput {
  readonly visitorSessionKey: string
  readonly path: string
  readonly locale: OfficialSiteLocale
  readonly utmSource?: string
  readonly utmMedium?: string
  readonly utmCampaign?: string
  readonly referrerHost?: string
}

export interface RegistrationFunnelStageCounts {
  readonly visits: number
  readonly signups: number
  readonly onboardingCompleted: number
  readonly firstTopups: number
  readonly visitToSignupRateBps: number
  readonly signupToOnboardingRateBps: number
  readonly onboardingToTopupRateBps: number
}

export interface RegistrationFunnelReport {
  readonly overall: RegistrationFunnelStageCounts
  readonly bySource: Readonly<Record<string, RegistrationFunnelStageCounts>>
}

export interface PortableTenantExportBundle {
  readonly tenantId: string
  readonly exportedAtIso: string
  readonly exportedByUserId: string
  readonly redactedForViewer: boolean
  readonly payloadJson: string
  readonly sha256Checksum: string
}

export interface PlatformMarketingFunnelDeps {
  readonly audit: AuditSink
  readonly growthOps?: GrowthOpsService
  readonly platformSelfTenantId?: string
  readonly now?: () => Date
}

export interface PlatformMarketingFunnelService {
  /** I7-01/02/03 构造本平台官网自用的 SiteSpec（含首页/功能/价目表/灯饰与小家电案例/模板/帮助文档/注册入口；严格限 zh-CN 与 en） */
  buildOfficialPlatformSiteSpec(): SiteSpec

  /** I7-03 使用平台自身的 @platform/renderer 与 @platform/guards 编译并校验官网静态快照与 CWV 性能预算 */
  compileAndVerifyOfficialSite(): {
    readonly artifact: CompiledReleaseArtifact
    readonly performanceAuditEn: PerformanceBudgetAudit
    readonly performanceAuditZh: PerformanceBudgetAudit
    readonly qaPassed: boolean
  }

  /** I7-04 注册漏斗：来源 -> 访问（联动 G1 无 Cookie 统计） -> 注册 -> 完成开通向导 -> 首次充值 */
  recordLandingVisit(input: AcquisitionTouchInput): { readonly visitId: string; readonly sourceKey: string }
  recordMerchantSignup(input: { readonly visitorSessionKey: string; readonly tenantId: string }): void
  recordOnboardingFinished(input: { readonly tenantId: string }): void
  recordFirstWalletTopup(input: { readonly tenantId: string; readonly amountMicros: number }): void
  getRegistrationFunnelReport(): RegistrationFunnelReport

  /** A2 / I5 租户全量可移植数据包导出（严格要求 tenant.delete_export 权限 + 步进验证 + SHA-256 校验摘要） */
  exportPortableTenantBundle(
    ctx: TenantContext,
    input: {
      readonly stepUpVerified: boolean
      readonly records: Readonly<Record<string, unknown>>
    },
  ): PortableTenantExportBundle
}
