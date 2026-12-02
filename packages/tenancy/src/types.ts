// A1 注册与登录 + A2 组织、成员与权限 + A4 企业验证与信任分级 + J5/CH-5 跨系统租户生命周期领域契约。
// 纯后端确定性领域服务：复用 @platform/core 的 Role/Permission/TrustLevel/AuditSink/WalletGate 与 @platform/adapters 的适配器接口。

import type { AuthAdapter, ExternalTenantMapping, KybScreeningAdapter, ProvisionOrchestrator } from '@platform/adapters'
import type { AdminLocale, AuditSink, Permission, Role, StaffRole, TenantContext, TrustLevel, WalletGate } from '@platform/core'

/** A5-15 免费成员数默认上限 */
export const DEFAULT_FREE_MEMBER_LIMIT = 5

/** A2-03 邮箱邀请有效期：7 天 */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** A2-04 所有权转让冷静期：24 小时 */
export const OWNERSHIP_TRANSFER_COOLDOWN_MS = 24 * 60 * 60 * 1000

/** A2-08 平台支持人员代入默认最长 2 小时 */
export const SUPPORT_GRANT_MAX_MS = 2 * 60 * 60 * 1000

/** A4-10 企业验证定期复核周期：365 天（12 个月） */
export const KYB_REVIEW_INTERVAL_MS = 365 * 24 * 60 * 60 * 1000

export type TenantLifecycleStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED'
export type InquiryVisibilityPolicy = 'ALL_SALES' | 'ASSIGNED_ONLY'

export interface TenantRecord {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly status: TenantLifecycleStatus
  readonly trustLevel: TrustLevel
  readonly hasCompletedFirstTopup: boolean
  readonly freeMemberLimit: number
  readonly inquiryVisibility: InquiryVisibilityPolicy
  readonly createdAtIso: string
}

export interface MembershipRecord {
  readonly id: string
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly role: Role
  readonly grants: readonly Permission[]
  readonly status: 'ACTIVE' | 'REMOVED'
  readonly twoFactorEnabled: boolean
  readonly lastStepUpAtIso: string | null
  readonly createdAtIso: string
}

export interface MemberInviteRecord {
  readonly id: string
  readonly tenantId: string
  readonly email: string
  readonly role: Exclude<Role, 'OWNER'>
  readonly invitedByUserId: string
  readonly status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'
  readonly expiresAtIso: string
  readonly createdAtIso: string
}

export interface OwnershipTransferRequest {
  readonly id: string
  readonly tenantId: string
  readonly fromOwnerUserId: string
  readonly toMemberUserId: string
  readonly recipientAcceptedAtIso: string | null
  readonly cooldownEndsAtIso: string | null
  readonly status: 'AWAITING_ACCEPTANCE' | 'IN_COOLDOWN' | 'COMPLETED' | 'CANCELLED'
}

export interface SupportAccessGrant {
  readonly id: string
  readonly tenantId: string
  readonly staffId: string
  readonly staffRole: StaffRole
  readonly approvedByOwnerUserId: string
  readonly reason: string
  readonly readOnly: boolean
  readonly expiresAtIso: string
  readonly revokedAtIso: string | null
}

/** A4-05 持股 25% 及以上最终受益人 */
export interface BeneficialOwnerInput {
  readonly name: string
  readonly nationality: string
  readonly residencyCountry: string
  readonly ownershipPercent: number
}

/** A4-11 RESTRICTED 验证证照元数据（每次读取必须写审计日志） */
export interface KybDocumentRecord {
  readonly id: string
  readonly tenantId: string
  readonly caseId: string
  readonly docKind: 'BUSINESS_REGISTRATION' | 'TAX_CERTIFICATE' | 'REPRESENTATIVE_ID' | 'DOMAIN_CONTROL_PROOF'
  readonly encryptedStorageKey: string
  readonly retainUntilIso: string
}

export type KybCaseStatus = 'PENDING_REVIEW' | 'NEEDS_SUPPLEMENT' | 'APPROVED' | 'REJECTED' | 'APPEALED'

export interface KybSubmissionInput {
  readonly registrationCountry: 'MY' | 'SG' | 'VN' | string
  readonly registrationNumber: string
  readonly legalName: string
  readonly legalRepresentative: string
  readonly registeredAddress: string
  readonly operatingAddress: string
  readonly beneficialOwners: readonly BeneficialOwnerInput[]
  readonly documents: readonly Omit<KybDocumentRecord, 'id' | 'tenantId' | 'caseId'>[]
  readonly domainOrCorporateEmailVerified: boolean
  readonly idempotencyKey: string
}

export interface KybCaseRecord {
  readonly id: string
  readonly tenantId: string
  readonly status: KybCaseStatus
  readonly riskTier: 'LOW' | 'MEDIUM' | 'HIGH'
  readonly sanctionHit: boolean
  readonly screeningRef: string
  readonly appealUsed: boolean
  readonly approvedAtIso: string | null
  readonly nextReviewDueIso: string | null
  readonly rejectionReason: string | null
  readonly documents: readonly KybDocumentRecord[]
}

export interface InquirySummaryView {
  readonly id: string
  readonly tenantId: string
  readonly assignedToUserId: string | null
  readonly buyerName: string
  readonly buyerEmail: string
  readonly buyerPhone: string
  readonly subject: string
}

export interface TenancyServiceDeps {
  readonly auth: AuthAdapter
  readonly kybScreening: KybScreeningAdapter
  readonly orchestrator: ProvisionOrchestrator
  readonly audit: AuditSink
  readonly walletForTenant: (tenantId: string) => WalletGate
  /** A5-24 企业验证按次原价（USD micros，默认按加价后从钱包扣费） */
  readonly kybFeeMicrosUsd?: number
  readonly now?: () => Date
  /** R1 内测开关：为 true 时即使低风险也进入人工复核队列（A4-08） */
  readonly forceManualKybInBeta?: boolean
}

export interface TenancyService {
  // A1 注册、OTP 验证登录、频控与步进重认证
  requestLoginOtp(input: { email: string; ip: string }): Promise<{ challengeId: string; codeForLocalDevOnly?: string }>
  /**
   * 注意：首次注册返回原始 sessionToken；幂等重放（已消费 challenge 的相同请求）运行时 sessionToken 为 undefined，
   * 持新 OTP 合法重放则返回新签发令牌。类型保持 string 以兼容既有调用方，调用方须按上述语义判空。
   */
  registerWithOtp(input: {
    challengeId: string
    code: string
    userId: string
    tenantName: string
    tenantSlug: string
    idempotencyKey: string
    ip?: string | null
  }): Promise<{
    tenant: TenantRecord
    owner: MembershipRecord
    sessionToken: string
    sessionTokenHash: string
    externalMappings: readonly ExternalTenantMapping[]
  }>
  loginWithOtp(input: {
    challengeId: string
    code: string
    userId: string
    tenantId: string
    ip?: string | null
  }): Promise<{ sessionToken: string; sessionTokenHash: string; context: TenantContext }>
  recordStepUpAuth(ctx: TenantContext): Promise<void>
  assertStepUpFresh(ctx: TenantContext, maxAgeSec?: number): void

  // A2 组织、成员、权限守卫、所有权转让与支持代入
  assertAccess(ctx: TenantContext, permission: Permission, mode: 'read' | 'write', opts?: { ownerConsented?: boolean }): void
  listUserTenants(userId: string): readonly { tenant: TenantRecord; membership: MembershipRecord }[]
  switchTenantContext(input: { userId: string; targetTenantId: string; locale?: AdminLocale; timeZone?: string; requestId: string }): TenantContext
  inviteMember(ctx: TenantContext, input: { email: string; role: Exclude<Role, 'OWNER'> }): Promise<MemberInviteRecord>
  acceptInvite(input: { inviteId: string; userId: string; email: string }): Promise<MembershipRecord>
  grantExtraPermission(ctx: TenantContext, input: { targetMembershipId: string; permission: Permission }): Promise<MembershipRecord>
  removeMember(ctx: TenantContext, input: { targetMembershipId: string }): Promise<{ revokedSessions: number }>
  initiateOwnershipTransfer(ctx: TenantContext, input: { toMemberUserId: string }): Promise<OwnershipTransferRequest>
  acceptOwnershipTransfer(ctx: TenantContext, input: { transferId: string }): Promise<OwnershipTransferRequest>
  finalizeOwnershipTransfer(ctx: TenantContext, input: { transferId: string }): Promise<OwnershipTransferRequest>
  setInquiryVisibility(ctx: TenantContext, policy: InquiryVisibilityPolicy): Promise<TenantRecord>
  filterVisibleInquiries(ctx: TenantContext, inquiries: readonly InquirySummaryView[]): InquirySummaryView[]
  grantSupportAccess(
    ctx: TenantContext,
    input: { staffId: string; staffRole: StaffRole; reason: string; durationMinutes?: number },
  ): Promise<SupportAccessGrant>
  readWithSupportAccess(input: { grantId: string; staffId: string; tenantId: string; action: string }): Promise<{ allowed: true; readOnly: boolean }>

  // A4 企业验证 KYB、信任分级与受控证照访问
  markFirstTopupCompleted(tenantId: string): void
  submitKybCase(ctx: TenantContext, input: KybSubmissionInput): Promise<KybCaseRecord>
  reviewKybCaseByStaff(input: {
    staffId: string
    staffRole: StaffRole
    tenantId: string
    caseId: string
    decision: 'APPROVE_T1' | 'APPROVE_T2' | 'REQUIRE_SUPPLEMENT' | 'REJECT'
    reason: string
  }): Promise<KybCaseRecord>
  appealKybCase(ctx: TenantContext, input: { caseId: string; supplementNote: string }): Promise<KybCaseRecord>
  readKybDocument(input: { actorId: string; actorKind: 'MEMBER' | 'STAFF'; tenantId: string; documentId: string; reason: string }): Promise<KybDocumentRecord>
  assertTrustCapability(
    tenantId: string,
    capability: 'subdomain_noindex_publish' | 'custom_domain' | 'social_autopublish' | 'cert_badge' | 'online_payment',
  ): void
  checkKybReviewDue(tenantId: string): boolean

  // CH-5 / J5-09 租户停用与跨九系统级联清除
  deactivateAndPurgeTenant(ctx: TenantContext): Promise<{ completed: boolean; revokedSessions: number; purgedSystems: readonly string[] }>
  getTenant(tenantId: string): TenantRecord | null
}
