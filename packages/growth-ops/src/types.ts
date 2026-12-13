// F1/F2/F4 社媒连接、内容计划与媒体合规 + G1..G4 无 Cookie 站点统计、漏斗归因与经营周报 + I1/I2/I3/I5/I6 哈希链审计、信任风控冻结、GDPR 合规与 SLO 监控。

import type { AuditEntry, AuditSink, FactRecord, StaffRole } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import type { ContentPillar } from '@platform/industry-packs'

// ---------------------------------------------------------------- I3 不可篡改哈希链审计日志

export interface ImmutableAuditRecord {
  readonly seq: number
  readonly id: string
  readonly tenantId: string | null
  readonly actorKind: string
  readonly actorId: string
  readonly action: string
  readonly targetType: string
  readonly targetId: string | null
  readonly createdAtIso: string
  readonly prevHash: string
  readonly entryHash: string
  readonly safeMetadata: Readonly<Record<string, unknown>>
}

export interface ImmutableAuditLedger extends AuditSink {
  queryForTenant(tenantId: string): readonly ImmutableAuditRecord[]
  exportDailyDigest(datePrefix: string): { readonly date: string; readonly count: number; readonly tipHash: string }
  verifyChainIntegrity(): { readonly intact: boolean; readonly totalRecords: number; readonly brokenAtSeq: number | null }
  /** 模拟非法篡改测试校验接口（或直接通过不可变冻结对象拒绝运行时修改） */
  allRecordsReadonly(): readonly ImmutableAuditRecord[]
}

// ---------------------------------------------------------------- F1 / F2 / F4 社媒账号、周计划与媒体守卫

export interface ConnectedSocialAccount {
  readonly id: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly handle: string
  readonly status: 'CONNECTED' | 'TOKEN_EXPIRED' | 'DISCONNECTED'
  readonly tokenExpiresAtIso: string
}

export interface PlannedSocialSlot {
  readonly slotId: string
  readonly tenantId: string
  readonly platform: SocialGatePlatform
  readonly pillarCode: string
  readonly sourceFactId: string
  readonly scheduledAtIso: string
  readonly status: 'PLANNED' | 'CANCELLED' | 'PUBLISHED'
}

// ---------------------------------------------------------------- G1..G4 无 Cookie 统计、归因与周报

export interface PrivacyPageviewInput {
  readonly tenantId: string
  readonly pathname: string
  readonly userAgent: string
  readonly referrerHost?: string
  readonly utmCampaign?: string
  readonly socialPostId?: string
  readonly countryCode?: string
}

export interface WeeklyBusinessDigest {
  readonly tenantId: string
  readonly totalVisits: number
  readonly botFilteredCount: number
  readonly totalInquiries: number
  readonly socialAttributedVisits: number
  readonly socialAttributedInquiries: number
  readonly conversionRateBps: number
}

// ---------------------------------------------------------------- I1 / I2 / I5 / I6 平台运营、风控熔断、合规删除导出与 5 分钟探针 SLO

export interface ComplianceDsrTicket {
  readonly id: string
  readonly tenantId: string
  readonly kind: 'DATA_EXPORT' | 'DATA_ERASURE'
  readonly requesterEmailHash: string
  readonly status: 'OPEN' | 'COMPLETED'
  readonly dueAtIso: string
}

export interface ProbeSampleInput {
  readonly tenantId: string
  readonly target: 'HOMEPAGE' | 'INQUIRY_API'
  readonly statusCode: number
  readonly latencyMs: number
}

export interface GrowthOpsService {
  readonly auditLedger: ImmutableAuditLedger

  // F1 / F2 / F4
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

  // G1..G4
  recordStorefrontVisit(input: PrivacyPageviewInput): { counted: boolean; setCookieHeader: null }
  recordAttributedInquiry(input: { tenantId: string; socialPostId?: string; createdAtIso?: string }): void
  buildWeeklyDigest(tenantId: string): WeeklyBusinessDigest

  // I1 / I2 运营跨租户访问（必填工单号与理由并写审计）与恶意租户一键紧急冻结
  executeStaffCrossTenantAction(input: {
    staffId: string
    staffRole: StaffRole
    targetTenantId: string
    ticketId: string
    reason: string
    action: string
  }): Promise<void>
  emergencyFreezeTenant(input: {
    staffId: string
    staffRole: StaffRole
    tenantId: string
    reason: string
  }): Promise<{ siteFrozen: true; automationsPaused: true; cancelledSlots: number }>
  isTenantEmergencyFrozen(tenantId: string): boolean

  // I5 合规权利请求（导出/擦除，不存明文邮箱）+ I6 5 分钟探针与错误率 SLO 告警
  openComplianceTicket(input: { tenantId: string; kind: ComplianceDsrTicket['kind']; requesterEmail: string; nowIso: string }): ComplianceDsrTicket
  completeComplianceTicket(tenantId: string, ticketId: string): ComplianceDsrTicket
  recordSyntheticProbe(sample: ProbeSampleInput): void
  evaluateTenantSlo(tenantId: string, maxErrorRateBps?: number): { healthy: boolean; errorRateBps: number; p95LatencyMs: number }
}

export type { AuditEntry }
