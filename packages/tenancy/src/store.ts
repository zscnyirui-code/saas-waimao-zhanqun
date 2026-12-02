// @platform/tenancy 内部状态存储与公共领域辅助函数（不对外暴露可变引用）

import type { ExternalTenantMapping } from '@platform/adapters'
import type { AuditEntry, Permission, Role, StaffRole, TenantContext, TrustLevel } from '@platform/core'
import { AppError } from '@platform/core'
import type {
  InquiryVisibilityPolicy,
  KybCaseRecord,
  KybCaseStatus,
  KybDocumentRecord,
  MemberInviteRecord,
  MembershipRecord,
  OwnershipTransferRequest,
  SupportAccessGrant,
  TenancyServiceDeps,
  TenantLifecycleStatus,
  TenantRecord,
} from './types.ts'

/** A1-05 服务端会话有效期：14 天（秒） */
export const SESSION_TTL_SEC = 14 * 24 * 60 * 60

export interface MutableTenant {
  id: string
  name: string
  slug: string
  status: TenantLifecycleStatus
  trustLevel: TrustLevel
  hasCompletedFirstTopup: boolean
  freeMemberLimit: number
  inquiryVisibility: InquiryVisibilityPolicy
  createdAtIso: string
}

export interface MutableMembership {
  id: string
  tenantId: string
  userId: string
  email: string
  role: Role
  grants: Permission[]
  status: 'ACTIVE' | 'REMOVED'
  twoFactorEnabled: boolean
  lastStepUpAtIso: string | null
  createdAtIso: string
}

export interface MutableInvite {
  id: string
  tenantId: string
  email: string
  role: Exclude<Role, 'OWNER'>
  invitedByUserId: string
  status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'
  expiresAtIso: string
  createdAtIso: string
}

export interface MutableTransfer {
  id: string
  tenantId: string
  fromOwnerUserId: string
  toMemberUserId: string
  recipientAcceptedAtIso: string | null
  cooldownEndsAtIso: string | null
  status: 'AWAITING_ACCEPTANCE' | 'IN_COOLDOWN' | 'COMPLETED' | 'CANCELLED'
}

export interface MutableSupportGrant {
  id: string
  tenantId: string
  staffId: string
  staffRole: StaffRole
  approvedByOwnerUserId: string
  reason: string
  readOnly: boolean
  expiresAtIso: string
  revokedAtIso: string | null
}

export interface MutableKybCase {
  id: string
  tenantId: string
  status: KybCaseStatus
  riskTier: 'LOW' | 'MEDIUM' | 'HIGH'
  sanctionHit: boolean
  screeningRef: string
  appealUsed: boolean
  approvedAtIso: string | null
  nextReviewDueIso: string | null
  rejectionReason: string | null
  documents: KybDocumentRecord[]
}

export interface RegistrationResult {
  readonly tenant: TenantRecord
  readonly owner: MembershipRecord
  /** 仅首次注册响应与新签发会话的重放响应携带；幂等快照从不保存原始令牌 */
  readonly sessionToken: string
  readonly sessionTokenHash: string
  readonly externalMappings: readonly ExternalTenantMapping[]
}

export interface RegistrationSnapshot {
  readonly userId: string
  readonly tenantSlug: string
  /** 首次注册消费的 challenge 及其验证码摘要，用于识别“完全相同的请求重放” */
  readonly challengeId: string
  readonly codeDigest: string
  readonly result: Omit<RegistrationResult, 'sessionToken'>
}

export interface TenancyStore {
  readonly deps: TenancyServiceDeps
  readonly tenants: Map<string, MutableTenant>
  readonly slugToTenantId: Map<string, string>
  readonly membershipsById: Map<string, MutableMembership>
  readonly invitesById: Map<string, MutableInvite>
  readonly transfersById: Map<string, MutableTransfer>
  readonly supportGrantsById: Map<string, MutableSupportGrant>
  readonly kybCasesById: Map<string, MutableKybCase>
  readonly kybDocsById: Map<string, KybDocumentRecord>
  readonly registrationIdem: Map<string, RegistrationSnapshot>
  readonly kybIdem: Map<string, string>
  readonly otpRequestsByIp: Map<string, number[]>
  readonly otpRequestsByEmail: Map<string, number[]>
  readonly otpFailuresByChallenge: Map<string, number>
  readonly sessionsByTenantUser: Map<string, Set<string>>
  now(): Date
}

export function createTenancyStore(deps: TenancyServiceDeps): TenancyStore {
  return {
    deps,
    tenants: new Map(),
    slugToTenantId: new Map(),
    membershipsById: new Map(),
    invitesById: new Map(),
    transfersById: new Map(),
    supportGrantsById: new Map(),
    kybCasesById: new Map(),
    kybDocsById: new Map(),
    registrationIdem: new Map(),
    kybIdem: new Map(),
    otpRequestsByIp: new Map(),
    otpRequestsByEmail: new Map(),
    otpFailuresByChallenge: new Map(),
    sessionsByTenantUser: new Map(),
    now: () => (deps.now ? deps.now() : new Date()),
  }
}

export function cloneTenant(t: MutableTenant): TenantRecord {
  return { ...t }
}

export function cloneMembership(m: MutableMembership): MembershipRecord {
  return { ...m, grants: [...m.grants] }
}

export function cloneInvite(i: MutableInvite): MemberInviteRecord {
  return { ...i }
}

export function cloneTransfer(t: MutableTransfer): OwnershipTransferRequest {
  return { ...t }
}

export function cloneSupportGrant(g: MutableSupportGrant): SupportAccessGrant {
  return { ...g }
}

export function cloneKybCase(c: MutableKybCase): KybCaseRecord {
  return { ...c, documents: c.documents.map((d) => ({ ...d })) }
}

/** 校验并获取活跃租户；不存在抛 not_found，已停用/删除抛 forbidden */
export function requireActiveTenant(store: TenancyStore, tenantId: string): MutableTenant {
  const tenant = store.tenants.get(tenantId)
  if (!tenant) {
    throw new AppError('not_found', `租户不存在: ${tenantId}`)
  }
  if (tenant.status !== 'ACTIVE') {
    throw new AppError('forbidden', `租户当前状态不允许操作: ${tenant.status}`)
  }
  return tenant
}

/** 查找用户在指定租户下的活跃成员记录 */
export function findActiveMembership(store: TenancyStore, tenantId: string, userId: string): MutableMembership | undefined {
  for (const m of store.membershipsById.values()) {
    if (m.tenantId === tenantId && m.userId === userId && m.status === 'ACTIVE') {
      return m
    }
  }
  return undefined
}

/** 判断用户是否曾是租户成员（含已移除） */
export function hasAnyMembershipRecord(store: TenancyStore, tenantId: string, userId: string): boolean {
  for (const m of store.membershipsById.values()) {
    if (m.tenantId === tenantId && m.userId === userId) {
      return true
    }
  }
  return false
}

/** 校验请求上下文中的租户与成员身份仍然活跃且一致 */
export function requireActiveContext(store: TenancyStore, ctx: TenantContext): { tenant: MutableTenant; membership: MutableMembership } {
  const tenant = store.tenants.get(ctx.tenantId)
  if (!tenant) {
    throw new AppError('forbidden', '租户不存在')
  }
  if (tenant.status !== 'ACTIVE') {
    throw new AppError('forbidden', `租户已停用或删除: ${tenant.status}`)
  }
  const membership = store.membershipsById.get(ctx.membershipId)
  if (!membership || membership.tenantId !== ctx.tenantId || membership.userId !== ctx.userId || membership.status !== 'ACTIVE') {
    throw new AppError('forbidden', '成员身份无效或已被移除')
  }
  return { tenant, membership }
}

export function listTenantMemberships(store: TenancyStore, tenantId: string, status?: 'ACTIVE' | 'REMOVED'): MutableMembership[] {
  const out: MutableMembership[] = []
  for (const m of store.membershipsById.values()) {
    if (m.tenantId === tenantId && (!status || m.status === status)) {
      out.push(m)
    }
  }
  return out
}

export async function recordAudit(store: TenancyStore, entry: AuditEntry): Promise<void> {
  await store.deps.audit.record(entry)
}

function sessionBucketKey(tenantId: string, userId: string): string {
  return `${tenantId}\0${userId}`
}

export function trackSession(store: TenancyStore, tenantId: string, userId: string, tokenHash: string): void {
  const key = sessionBucketKey(tenantId, userId)
  let bucket = store.sessionsByTenantUser.get(key)
  if (!bucket) {
    bucket = new Set()
    store.sessionsByTenantUser.set(key, bucket)
  }
  bucket.add(tokenHash)
}

export function countTrackedSessionsForUser(store: TenancyStore, tenantId: string, userId: string): number {
  return store.sessionsByTenantUser.get(sessionBucketKey(tenantId, userId))?.size ?? 0
}

export function clearTrackedSessionsForTenant(store: TenancyStore, tenantId: string): number {
  const prefix = `${tenantId}\0`
  let total = 0
  for (const [key, bucket] of store.sessionsByTenantUser.entries()) {
    if (key.startsWith(prefix)) {
      total += bucket.size
      store.sessionsByTenantUser.delete(key)
    }
  }
  return total
}

export function requireNonEmptyString(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} 不能为空`)
  }
  return value.trim()
}
