// A1 注册、登录、频控与步进重认证 + A2 组织成员、权限矩阵、所有权转让、询盘脱敏与支持代入 + CH-5 租户停用清除

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { AdminLocale, StaffRole, TenantContext } from '@platform/core'
import {
  AppError,
  accessOf,
  assertCan,
  canAssignRole,
  DEFAULT_ADMIN_LOCALE,
  grantablePermissions,
  isAdminLocale,
  isPermission,
  isRole,
  STAFF_ROLES,
} from '@platform/core'
import type { MutableMembership, MutableTenant, RegistrationResult, TenancyStore } from './store.ts'
import {
  clearTrackedSessionsForTenant,
  cloneInvite,
  cloneMembership,
  cloneSupportGrant,
  cloneTenant,
  cloneTransfer,
  countTrackedSessionsForUser,
  findActiveMembership,
  hasAnyMembershipRecord,
  listTenantMemberships,
  recordAudit,
  requireActiveContext,
  requireActiveTenant,
  requireNonEmptyString,
  SESSION_TTL_SEC,
  trackSession,
} from './store.ts'
import type {
  InquirySummaryView,
  InquiryVisibilityPolicy,
  MemberInviteRecord,
  MembershipRecord,
  OwnershipTransferRequest,
  SupportAccessGrant,
  TenancyService,
  TenantRecord,
} from './types.ts'
import { DEFAULT_FREE_MEMBER_LIMIT, INVITE_TTL_MS, OWNERSHIP_TRANSFER_COOLDOWN_MS, SUPPORT_GRANT_MAX_MS } from './types.ts'

/** A1-03 / A1-11 OTP 请求限流窗口与阈值 */
const OTP_RATE_WINDOW_MS = 15 * 60 * 1000
const OTP_MAX_PER_IP = 10
const OTP_MAX_PER_EMAIL = 5
/** A1-11 连续输错 OTP 上限：第 6 次尝试立即拦截 */
const OTP_MAX_VERIFY_FAILURES = 5
/** A1-07 敏感操作步进重认证默认有效期（秒） */
const DEFAULT_STEP_UP_MAX_AGE_SEC = 600

const TENANT_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function pruneAndCheckWindowLimit(buckets: Map<string, number[]>, key: string, nowMs: number, limit: number, label: string): void {
  const existing = buckets.get(key)
  const fresh = existing ? existing.filter((ts) => nowMs - ts < OTP_RATE_WINDOW_MS) : []
  if (fresh.length === 0) {
    buckets.delete(key)
  } else {
    buckets.set(key, fresh)
  }
  if (fresh.length >= limit) {
    throw new AppError('rate_limited', `${label} 请求过于频繁，请稍后再试`)
  }
}

function recordWindowHit(buckets: Map<string, number[]>, key: string, nowMs: number): void {
  const list = buckets.get(key) ?? []
  list.push(nowMs)
  buckets.set(key, list)
}

function registrationCodeDigest(challengeId: string, code: string): string {
  return createHash('sha256').update(`${challengeId.trim()}\0${code.trim()}`).digest('hex')
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex')
  const bb = Buffer.from(b, 'hex')
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

async function verifyOtpWithBruteForceGuard(store: TenancyStore, challengeId: string, code: string): Promise<string> {
  const cid = requireNonEmptyString(challengeId, 'challengeId')
  const trimmedCode = requireNonEmptyString(code, 'code')
  const failures = store.otpFailuresByChallenge.get(cid) ?? 0
  if (failures >= OTP_MAX_VERIFY_FAILURES) {
    throw new AppError('rate_limited', '验证码连续验证失败次数过多，已触发限流保护')
  }

  const verified = await store.deps.auth.verifyEmailOtp(cid, trimmedCode)
  if (!verified.verified || !verified.email) {
    store.otpFailuresByChallenge.set(cid, failures + 1)
    throw new AppError('unauthenticated', '邮箱验证码无效或已过期')
  }

  store.otpFailuresByChallenge.delete(cid)
  return verified.email.trim().toLowerCase()
}

function buildTenantContext(
  tenant: MutableTenant,
  membership: MutableMembership,
  opts: { locale?: AdminLocale; timeZone?: string; requestId: string; ip?: string | null },
): TenantContext {
  return {
    tenantId: tenant.id,
    userId: membership.userId,
    membershipId: membership.id,
    role: membership.role,
    grants: [...membership.grants],
    trustLevel: tenant.trustLevel,
    locale: opts.locale ?? DEFAULT_ADMIN_LOCALE,
    timeZone: opts.timeZone && opts.timeZone.trim().length > 0 ? opts.timeZone.trim() : 'UTC',
    requestId: opts.requestId,
    ip: opts.ip ?? null,
    country: null,
  }
}

type AuthAndOrgService = Pick<
  TenancyService,
  | 'requestLoginOtp'
  | 'registerWithOtp'
  | 'loginWithOtp'
  | 'recordStepUpAuth'
  | 'assertStepUpFresh'
  | 'assertAccess'
  | 'listUserTenants'
  | 'switchTenantContext'
  | 'inviteMember'
  | 'acceptInvite'
  | 'grantExtraPermission'
  | 'removeMember'
  | 'initiateOwnershipTransfer'
  | 'acceptOwnershipTransfer'
  | 'finalizeOwnershipTransfer'
  | 'setInquiryVisibility'
  | 'filterVisibleInquiries'
  | 'grantSupportAccess'
  | 'readWithSupportAccess'
  | 'deactivateAndPurgeTenant'
  | 'getTenant'
>

export function createAuthAndOrgHandlers(store: TenancyStore): AuthAndOrgService {
  const assertAccessImpl: AuthAndOrgService['assertAccess'] = (ctx, permission, mode, opts) => {
    const { membership } = requireActiveContext(store, ctx)
    const conditions = assertCan({ role: membership.role, grants: membership.grants }, permission, mode)
    // A2-02 附带条件：FINANCE 执行 psp.manage 写操作需每次获得所有者同意
    if (mode === 'write' && conditions.includes('owner_consent_required') && opts?.ownerConsented !== true) {
      throw new AppError('forbidden', '该高风险财务操作需获得租户所有者同意', {
        permission,
        condition: 'owner_consent_required',
      })
    }
  }

  return {
    // ---------------------------------------------------------------- A1 注册、登录、频控与步进重认证

    async requestLoginOtp(input) {
      const email = requireNonEmptyString(input.email, 'email').toLowerCase()
      const ip = requireNonEmptyString(input.ip, 'ip')
      if (!email.includes('@')) {
        throw new AppError('invalid_input', '邮箱格式无效')
      }

      const nowMs = store.now().getTime()
      // A1-03 / A1-11 按来源 IP 与目标邮箱双维度限流
      pruneAndCheckWindowLimit(store.otpRequestsByIp, ip, nowMs, OTP_MAX_PER_IP, 'IP')
      pruneAndCheckWindowLimit(store.otpRequestsByEmail, email, nowMs, OTP_MAX_PER_EMAIL, '邮箱')

      recordWindowHit(store.otpRequestsByIp, ip, nowMs)
      recordWindowHit(store.otpRequestsByEmail, email, nowMs)

      return store.deps.auth.issueEmailOtp(email)
    },

    async registerWithOtp(input): Promise<RegistrationResult> {
      const userId = requireNonEmptyString(input.userId, 'userId')
      const tenantName = requireNonEmptyString(input.tenantName, 'tenantName')
      const rawSlug = requireNonEmptyString(input.tenantSlug, 'tenantSlug').toLowerCase()
      const idempotencyKey = requireNonEmptyString(input.idempotencyKey, 'idempotencyKey')

      if (!TENANT_SLUG_RE.test(rawSlug)) {
        throw new AppError('invalid_input', '租户 slug 格式无效，仅允许小写字母、数字与连字符')
      }

      // A1-02 幂等重放：任何重放都必须先证明持有有效验证码，快照不保存原始会话令牌
      const cached = store.registrationIdem.get(idempotencyKey)
      if (cached) {
        if (cached.userId !== userId || cached.tenantSlug !== rawSlug) {
          throw new AppError('idempotency_conflict', '相同 idempotencyKey 的注册参数不一致')
        }
        const replayChallengeId = requireNonEmptyString(input.challengeId, 'challengeId')
        const replayCode = requireNonEmptyString(input.code, 'code')
        if (replayChallengeId === cached.challengeId) {
          // 完全相同的请求（challenge 已被首次注册消费）：需验证码匹配，只返回不含令牌的结果
          const failures = store.otpFailuresByChallenge.get(replayChallengeId) ?? 0
          if (failures >= OTP_MAX_VERIFY_FAILURES) {
            throw new AppError('rate_limited', '验证码连续验证失败次数过多，已触发限流保护')
          }
          if (!timingSafeEqualHex(registrationCodeDigest(replayChallengeId, replayCode), cached.codeDigest)) {
            store.otpFailuresByChallenge.set(replayChallengeId, failures + 1)
            throw new AppError('unauthenticated', '邮箱验证码无效或已过期')
          }
          return { ...cached.result } as RegistrationResult & { sessionToken: string }
        }
        const replayEmail = await verifyOtpWithBruteForceGuard(store, replayChallengeId, replayCode)
        const existingOwner = store.membershipsById.get(cached.result.owner.id)
        if (!existingOwner || existingOwner.email !== replayEmail) {
          throw new AppError('forbidden', '验证码所属邮箱与注册所有者不一致')
        }
        const freshSession = await store.deps.auth.createSession({
          tenantId: cached.result.tenant.id,
          userId,
          ttlSec: SESSION_TTL_SEC,
        })
        trackSession(store, cached.result.tenant.id, userId, freshSession.tokenHash)
        return { ...cached.result, sessionToken: freshSession.token, sessionTokenHash: freshSession.tokenHash }
      }

      // 先验 OTP 再检查 slug 冲突，防止未验证用户枚举已占用 slug
      const verifiedEmail = await verifyOtpWithBruteForceGuard(store, input.challengeId, input.code)

      if (store.slugToTenantId.has(rawSlug)) {
        throw new AppError('conflict', `租户标识 ${rawSlug} 已被使用`)
      }

      const tenantId = randomUUID()
      const nowIso = store.now().toISOString()

      // J5-08 / A1-02 跨系统开户编排
      const externalMappings = await store.deps.orchestrator.provisionAll(tenantId, idempotencyKey)
      const session = await store.deps.auth.createSession({
        tenantId,
        userId,
        ttlSec: SESSION_TTL_SEC,
      })

      const tenant: MutableTenant = {
        id: tenantId,
        name: tenantName,
        slug: rawSlug,
        status: 'ACTIVE',
        trustLevel: 'T0',
        hasCompletedFirstTopup: false,
        freeMemberLimit: DEFAULT_FREE_MEMBER_LIMIT,
        inquiryVisibility: 'ALL_SALES',
        createdAtIso: nowIso,
      }
      const owner: MutableMembership = {
        id: randomUUID(),
        tenantId,
        userId,
        email: verifiedEmail,
        role: 'OWNER',
        grants: [],
        status: 'ACTIVE',
        twoFactorEnabled: false,
        lastStepUpAtIso: null,
        createdAtIso: nowIso,
      }

      store.tenants.set(tenantId, tenant)
      store.slugToTenantId.set(rawSlug, tenantId)
      store.membershipsById.set(owner.id, owner)
      trackSession(store, tenantId, userId, session.tokenHash)

      await recordAudit(store, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'tenant.registered',
        targetType: 'tenant',
        targetId: tenantId,
        ip: input.ip ?? null,
        metadata: { slug: rawSlug, trustLevel: 'T0', systemCount: externalMappings.length },
      })

      const result: RegistrationResult = {
        tenant: cloneTenant(tenant),
        owner: cloneMembership(owner),
        sessionToken: session.token,
        sessionTokenHash: session.tokenHash,
        externalMappings: [...externalMappings],
      }
      const { sessionToken: _issuedToken, ...snapshotResult } = result
      store.registrationIdem.set(idempotencyKey, {
        userId,
        tenantSlug: rawSlug,
        challengeId: input.challengeId,
        codeDigest: registrationCodeDigest(input.challengeId, input.code),
        result: snapshotResult,
      })
      return result
    },

    async loginWithOtp(input) {
      const userId = requireNonEmptyString(input.userId, 'userId')
      const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')

      // A1-11 优先验证 OTP 与撞库防爆破限制
      const verifiedEmail = await verifyOtpWithBruteForceGuard(store, input.challengeId, input.code)

      const tenant = requireActiveTenant(store, tenantId)
      const membership = findActiveMembership(store, tenantId, userId)
      if (!membership) {
        if (hasAnyMembershipRecord(store, tenantId, userId)) {
          throw new AppError('forbidden', '该成员资格已被移除')
        }
        throw new AppError('not_found', '用户不属于该租户')
      }
      if (membership.email !== verifiedEmail) {
        throw new AppError('forbidden', '登录邮箱与成员绑定邮箱不匹配')
      }

      const session = await store.deps.auth.createSession({
        tenantId: tenant.id,
        userId: membership.userId,
        ttlSec: SESSION_TTL_SEC,
      })
      trackSession(store, tenant.id, membership.userId, session.tokenHash)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: membership.userId },
        action: 'auth.login_otp',
        targetType: 'membership',
        targetId: membership.id,
        ip: input.ip ?? null,
      })

      return {
        sessionToken: session.token,
        sessionTokenHash: session.tokenHash,
        context: buildTenantContext(tenant, membership, {
          requestId: randomUUID(),
          ip: input.ip ?? null,
        }),
      }
    },

    async recordStepUpAuth(ctx) {
      const { tenant, membership } = requireActiveContext(store, ctx)
      const nowIso = store.now().toISOString()
      membership.lastStepUpAtIso = nowIso

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: membership.userId },
        action: 'auth.step_up_verified',
        targetType: 'membership',
        targetId: membership.id,
        ip: ctx.ip ?? null,
      })
    },

    assertStepUpFresh(ctx, maxAgeSec = DEFAULT_STEP_UP_MAX_AGE_SEC) {
      if (!Number.isFinite(maxAgeSec) || maxAgeSec <= 0) {
        throw new AppError('invalid_input', 'maxAgeSec 必须为正数')
      }
      const tenant = store.tenants.get(ctx.tenantId)
      const membership = store.membershipsById.get(ctx.membershipId)
      if (
        tenant?.status !== 'ACTIVE' ||
        !membership ||
        membership.tenantId !== ctx.tenantId ||
        membership.userId !== ctx.userId ||
        membership.status !== 'ACTIVE'
      ) {
        throw new AppError('unauthenticated', '当前会话成员状态无效')
      }
      if (!membership.lastStepUpAtIso) {
        throw new AppError('unauthenticated', '敏感操作需要完成步进重认证')
      }
      const elapsedMs = store.now().getTime() - Date.parse(membership.lastStepUpAtIso)
      if (elapsedMs < 0 || elapsedMs > maxAgeSec * 1000) {
        throw new AppError('unauthenticated', '步进重认证已过期，请重新验证')
      }
    },

    // ---------------------------------------------------------------- A2 组织、成员、权限与所有权转让

    assertAccess: assertAccessImpl,

    listUserTenants(userId) {
      const uid = requireNonEmptyString(userId, 'userId')
      const out: { tenant: TenantRecord; membership: MembershipRecord }[] = []
      for (const m of store.membershipsById.values()) {
        if (m.userId !== uid || m.status !== 'ACTIVE') {
          continue
        }
        const tenant = store.tenants.get(m.tenantId)
        if (tenant?.status !== 'ACTIVE') {
          continue
        }
        out.push({
          tenant: cloneTenant(tenant),
          membership: cloneMembership(m),
        })
      }
      return out
    },

    switchTenantContext(input) {
      const uid = requireNonEmptyString(input.userId, 'userId')
      const targetTenantId = requireNonEmptyString(input.targetTenantId, 'targetTenantId')
      const requestId = requireNonEmptyString(input.requestId, 'requestId')
      if (input.locale !== undefined && !isAdminLocale(input.locale)) {
        throw new AppError('invalid_input', `不支持的后台语言: ${String(input.locale)}`)
      }

      const tenant = requireActiveTenant(store, targetTenantId)
      const membership = findActiveMembership(store, targetTenantId, uid)
      if (!membership) {
        if (hasAnyMembershipRecord(store, targetTenantId, uid)) {
          throw new AppError('forbidden', '成员资格已被移除，无法切换租户')
        }
        throw new AppError('not_found', '当前用户不是目标租户的成员')
      }

      return buildTenantContext(tenant, membership, {
        locale: input.locale,
        timeZone: input.timeZone,
        requestId,
      })
    },

    async inviteMember(ctx, input): Promise<MemberInviteRecord> {
      assertAccessImpl(ctx, 'member.manage', 'write')
      const tenant = requireActiveTenant(store, ctx.tenantId)
      const actor = requireActiveContext(store, ctx).membership

      if (!isRole(input.role) || !canAssignRole({ role: actor.role, grants: actor.grants }, null, input.role)) {
        throw new AppError('forbidden', `无权邀请角色: ${String(input.role)}`)
      }
      const email = requireNonEmptyString(input.email, 'email').toLowerCase()
      if (!email.includes('@')) {
        throw new AppError('invalid_input', '受邀邮箱格式无效')
      }

      const activeMembers = listTenantMemberships(store, tenant.id, 'ACTIVE')
      if (activeMembers.some((m) => m.email === email)) {
        throw new AppError('conflict', '该邮箱已是租户的活跃成员')
      }
      // A5-15 / A2-03 校验免费成员上限
      if (activeMembers.length >= tenant.freeMemberLimit) {
        throw new AppError('precondition_failed', `活跃成员数已达到上限（${tenant.freeMemberLimit}）`)
      }

      const createdAt = store.now()
      const invite = {
        id: randomUUID(),
        tenantId: tenant.id,
        email,
        role: input.role,
        invitedByUserId: ctx.userId,
        status: 'PENDING' as const,
        expiresAtIso: new Date(createdAt.getTime() + INVITE_TTL_MS).toISOString(),
        createdAtIso: createdAt.toISOString(),
      }
      store.invitesById.set(invite.id, invite)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'member.invited',
        targetType: 'member_invite',
        targetId: invite.id,
        ip: ctx.ip ?? null,
        metadata: { role: input.role },
      })

      return cloneInvite(invite)
    },

    async acceptInvite(input): Promise<MembershipRecord> {
      const inviteId = requireNonEmptyString(input.inviteId, 'inviteId')
      const userId = requireNonEmptyString(input.userId, 'userId')
      const email = requireNonEmptyString(input.email, 'email').toLowerCase()

      const invite = store.invitesById.get(inviteId)
      if (!invite) {
        throw new AppError('not_found', '成员邀请不存在')
      }
      const tenant = requireActiveTenant(store, invite.tenantId)

      if (invite.status !== 'PENDING') {
        throw new AppError('invalid_state', `邀请当前状态不可接受: ${invite.status}`)
      }
      // A2-03 邀请有效期 7 天
      if (store.now().getTime() > Date.parse(invite.expiresAtIso)) {
        invite.status = 'EXPIRED'
        throw new AppError('invalid_state', '成员邀请已过期')
      }
      if (invite.email !== email) {
        throw new AppError('forbidden', '受邀邮箱与当前用户邮箱不匹配')
      }

      const activeMembers = listTenantMemberships(store, tenant.id, 'ACTIVE')
      if (activeMembers.some((m) => m.userId === userId || m.email === email)) {
        throw new AppError('conflict', '该用户已是租户的活跃成员')
      }
      if (activeMembers.length >= tenant.freeMemberLimit) {
        throw new AppError('precondition_failed', `活跃成员数已达到上限（${tenant.freeMemberLimit}）`)
      }

      const membership: MutableMembership = {
        id: randomUUID(),
        tenantId: tenant.id,
        userId,
        email,
        role: invite.role,
        grants: [],
        status: 'ACTIVE',
        twoFactorEnabled: false,
        lastStepUpAtIso: null,
        createdAtIso: store.now().toISOString(),
      }
      invite.status = 'ACCEPTED'
      store.membershipsById.set(membership.id, membership)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: userId },
        action: 'member.joined',
        targetType: 'membership',
        targetId: membership.id,
        metadata: { inviteId: invite.id, role: membership.role },
      })

      return cloneMembership(membership)
    },

    async grantExtraPermission(ctx, input): Promise<MembershipRecord> {
      assertAccessImpl(ctx, 'member.manage', 'write')
      const targetMembershipId = requireNonEmptyString(input.targetMembershipId, 'targetMembershipId')
      if (!isPermission(input.permission)) {
        throw new AppError('invalid_input', `未知权限标识: ${String(input.permission)}`)
      }

      const target = store.membershipsById.get(targetMembershipId)
      if (!target || target.tenantId !== ctx.tenantId) {
        throw new AppError('not_found', '目标成员不存在')
      }
      if (target.status !== 'ACTIVE') {
        throw new AppError('invalid_state', '目标成员已被移除')
      }

      // A2-02 仅允许授予矩阵中标记为 'G' 的可授权格
      if (!grantablePermissions(target.role).includes(input.permission)) {
        throw new AppError('forbidden', `角色 ${target.role} 不支持额外授予 ${input.permission}`)
      }

      if (!target.grants.includes(input.permission)) {
        target.grants.push(input.permission)
      }

      await recordAudit(store, {
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'member.permission_granted',
        targetType: 'membership',
        targetId: target.id,
        ip: ctx.ip ?? null,
        metadata: { permission: input.permission },
      })

      return cloneMembership(target)
    },

    async removeMember(ctx, input) {
      assertAccessImpl(ctx, 'member.manage', 'write')
      const actor = requireActiveContext(store, ctx).membership
      const targetMembershipId = requireNonEmptyString(input.targetMembershipId, 'targetMembershipId')

      const target = store.membershipsById.get(targetMembershipId)
      if (!target || target.tenantId !== ctx.tenantId) {
        throw new AppError('not_found', '目标成员不存在')
      }
      if (target.status !== 'ACTIVE') {
        throw new AppError('invalid_state', '目标成员已被移除')
      }

      // A2-04 禁止移除租户唯一的最后一位 OWNER；管理员无权动所有者
      if (target.role === 'OWNER') {
        const activeOwners = listTenantMemberships(store, ctx.tenantId, 'ACTIVE').filter((m) => m.role === 'OWNER')
        if (activeOwners.length <= 1) {
          throw new AppError('invalid_state', '不能移除租户唯一的最后一位所有者')
        }
        if (actor.role !== 'OWNER') {
          throw new AppError('forbidden', '管理员无权移除租户所有者')
        }
      }

      target.status = 'REMOVED'

      // A2-04 / A1-13 移除成员立即吊销外部认证会话
      const trackedUserSessions = countTrackedSessionsForUser(store, ctx.tenantId, target.userId)
      const revokedInAuth = await store.deps.auth.revokeTenantSessions(ctx.tenantId)
      clearTrackedSessionsForTenant(store, ctx.tenantId)
      const revokedSessions = Math.max(trackedUserSessions, revokedInAuth)

      await recordAudit(store, {
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'member.removed',
        targetType: 'membership',
        targetId: target.id,
        ip: ctx.ip ?? null,
        metadata: { targetUserId: target.userId, revokedSessions },
      })

      return { revokedSessions }
    },

    async initiateOwnershipTransfer(ctx, input): Promise<OwnershipTransferRequest> {
      const { tenant, membership: fromOwner } = requireActiveContext(store, ctx)
      if (fromOwner.role !== 'OWNER') {
        throw new AppError('forbidden', '仅当前所有者可发起所有权转让')
      }

      const toMemberUserId = requireNonEmptyString(input.toMemberUserId, 'toMemberUserId')
      if (toMemberUserId === fromOwner.userId) {
        throw new AppError('invalid_input', '不能将所有权转让给自己')
      }

      const recipient = findActiveMembership(store, tenant.id, toMemberUserId)
      if (!recipient) {
        throw new AppError('not_found', '接收方不是当前租户的活跃成员')
      }

      for (const existing of store.transfersById.values()) {
        if (existing.tenantId === tenant.id && (existing.status === 'AWAITING_ACCEPTANCE' || existing.status === 'IN_COOLDOWN')) {
          throw new AppError('conflict', '当前租户已有进行中的所有权转让请求')
        }
      }

      const transfer = {
        id: randomUUID(),
        tenantId: tenant.id,
        fromOwnerUserId: fromOwner.userId,
        toMemberUserId,
        recipientAcceptedAtIso: null,
        cooldownEndsAtIso: null,
        status: 'AWAITING_ACCEPTANCE' as const,
      }
      store.transfersById.set(transfer.id, transfer)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'ownership_transfer.initiated',
        targetType: 'ownership_transfer',
        targetId: transfer.id,
        ip: ctx.ip ?? null,
        metadata: { toMemberUserId },
      })

      return cloneTransfer(transfer)
    },

    async acceptOwnershipTransfer(ctx, input): Promise<OwnershipTransferRequest> {
      const { tenant, membership } = requireActiveContext(store, ctx)
      const transferId = requireNonEmptyString(input.transferId, 'transferId')
      const transfer = store.transfersById.get(transferId)
      if (!transfer || transfer.tenantId !== tenant.id) {
        throw new AppError('not_found', '所有权转让请求不存在')
      }
      if (membership.userId !== transfer.toMemberUserId) {
        throw new AppError('forbidden', '仅指定的接收方可确认所有权转让')
      }
      if (transfer.status !== 'AWAITING_ACCEPTANCE') {
        throw new AppError('invalid_state', `转让请求当前状态不可确认: ${transfer.status}`)
      }

      // A2-04 双方确认后进入 24 小时冷静期
      const acceptedAt = store.now()
      transfer.recipientAcceptedAtIso = acceptedAt.toISOString()
      transfer.cooldownEndsAtIso = new Date(acceptedAt.getTime() + OWNERSHIP_TRANSFER_COOLDOWN_MS).toISOString()
      transfer.status = 'IN_COOLDOWN'

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'ownership_transfer.accepted',
        targetType: 'ownership_transfer',
        targetId: transfer.id,
        ip: ctx.ip ?? null,
        metadata: { cooldownEndsAtIso: transfer.cooldownEndsAtIso },
      })

      return cloneTransfer(transfer)
    },

    async finalizeOwnershipTransfer(ctx, input): Promise<OwnershipTransferRequest> {
      const { tenant, membership } = requireActiveContext(store, ctx)
      const transferId = requireNonEmptyString(input.transferId, 'transferId')
      const transfer = store.transfersById.get(transferId)
      if (!transfer || transfer.tenantId !== tenant.id) {
        throw new AppError('not_found', '所有权转让请求不存在')
      }
      if (membership.userId !== transfer.fromOwnerUserId && membership.userId !== transfer.toMemberUserId) {
        throw new AppError('forbidden', '仅转让双方可完成所有权交割')
      }
      if (transfer.status !== 'IN_COOLDOWN' || !transfer.cooldownEndsAtIso) {
        throw new AppError('invalid_state', `转让请求当前状态不可完成: ${transfer.status}`)
      }

      if (store.now().getTime() < Date.parse(transfer.cooldownEndsAtIso)) {
        throw new AppError('precondition_failed', '所有权转让尚在 24 小时冷静期内')
      }

      const fromOwner = findActiveMembership(store, tenant.id, transfer.fromOwnerUserId)
      const toMember = findActiveMembership(store, tenant.id, transfer.toMemberUserId)
      if (fromOwner?.role !== 'OWNER' || !toMember) {
        transfer.status = 'CANCELLED'
        throw new AppError('invalid_state', '转让双方成员状态已变更，转让已取消')
      }

      // 完成交割：原 OWNER 降为 ADMIN，接收方升为 OWNER
      fromOwner.role = 'ADMIN'
      toMember.role = 'OWNER'
      transfer.status = 'COMPLETED'

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'ownership_transfer.completed',
        targetType: 'ownership_transfer',
        targetId: transfer.id,
        ip: ctx.ip ?? null,
        metadata: { fromOwnerUserId: transfer.fromOwnerUserId, toMemberUserId: transfer.toMemberUserId },
      })

      return cloneTransfer(transfer)
    },

    async setInquiryVisibility(ctx, policy: InquiryVisibilityPolicy): Promise<TenantRecord> {
      assertAccessImpl(ctx, 'member.manage', 'write')
      if (policy !== 'ALL_SALES' && policy !== 'ASSIGNED_ONLY') {
        throw new AppError('invalid_input', `不支持的询盘可见范围策略: ${String(policy)}`)
      }
      const tenant = requireActiveTenant(store, ctx.tenantId)
      tenant.inquiryVisibility = policy

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'tenant.inquiry_visibility_updated',
        targetType: 'tenant',
        targetId: tenant.id,
        ip: ctx.ip ?? null,
        metadata: { policy },
      })

      return cloneTenant(tenant)
    },

    filterVisibleInquiries(ctx, inquiries): InquirySummaryView[] {
      assertAccessImpl(ctx, 'inquiry.view', 'read')
      const { tenant, membership } = requireActiveContext(store, ctx)
      const conditions = accessOf({ role: membership.role, grants: membership.grants }, 'inquiry.view').conditions

      const onlyOwnAssigned = tenant.inquiryVisibility === 'ASSIGNED_ONLY' && conditions.includes('own_only_if_configured')
      const redactContact = conditions.includes('redact_contact')

      const visible: InquirySummaryView[] = []
      for (const inq of inquiries) {
        // 严格租户隔离：剔除任何其他租户的数据
        if (inq.tenantId !== tenant.id) {
          continue
        }
        // A2-06 ASSIGNED_ONLY 模式下 SALES 仅见分配给自己的询盘
        if (onlyOwnAssigned && inq.assignedToUserId !== membership.userId) {
          continue
        }
        // D2-08 VIEWER 隐藏买家邮箱与电话
        if (redactContact) {
          visible.push({
            ...inq,
            buyerEmail: '***',
            buyerPhone: '***',
          })
        } else {
          visible.push({ ...inq })
        }
      }
      return visible
    },

    async grantSupportAccess(ctx, input): Promise<SupportAccessGrant> {
      const { tenant, membership } = requireActiveContext(store, ctx)
      // A2-08 仅租户所有者可批准平台支持代入
      if (membership.role !== 'OWNER') {
        throw new AppError('forbidden', '仅租户所有者可批准平台支持代入')
      }

      const staffId = requireNonEmptyString(input.staffId, 'staffId')
      const reason = requireNonEmptyString(input.reason, 'reason')
      if (!(STAFF_ROLES as readonly string[]).includes(input.staffRole)) {
        throw new AppError('invalid_input', `非法平台员工角色: ${String(input.staffRole)}`)
      }

      let ttlMs = SUPPORT_GRANT_MAX_MS
      if (input.durationMinutes !== undefined) {
        if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
          throw new AppError('invalid_input', '支持代入授权时长必须大于 0 分钟')
        }
        // 超出最长 2 小时上限时截断至 SUPPORT_GRANT_MAX_MS
        ttlMs = Math.min(Math.floor(input.durationMinutes * 60 * 1000), SUPPORT_GRANT_MAX_MS)
      }

      const grant = {
        id: randomUUID(),
        tenantId: tenant.id,
        staffId,
        staffRole: input.staffRole as StaffRole,
        approvedByOwnerUserId: membership.userId,
        reason,
        readOnly: true,
        expiresAtIso: new Date(store.now().getTime() + ttlMs).toISOString(),
        revokedAtIso: null,
      }
      store.supportGrantsById.set(grant.id, grant)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: membership.userId },
        action: 'support_access.granted',
        targetType: 'support_access_grant',
        targetId: grant.id,
        ip: ctx.ip ?? null,
        metadata: { staffId, staffRole: input.staffRole, reason, expiresAtIso: grant.expiresAtIso },
      })

      return cloneSupportGrant(grant)
    },

    async readWithSupportAccess(input) {
      const grantId = requireNonEmptyString(input.grantId, 'grantId')
      const staffId = requireNonEmptyString(input.staffId, 'staffId')
      const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
      const action = requireNonEmptyString(input.action, 'action')

      const grant = store.supportGrantsById.get(grantId)
      if (!grant || grant.tenantId !== tenantId || grant.staffId !== staffId) {
        throw new AppError('forbidden', '支持代入授权不存在或与当前租户/员工不匹配')
      }
      const tenant = store.tenants.get(tenantId)
      if (tenant?.status !== 'ACTIVE') {
        throw new AppError('forbidden', '租户已停用或不存在')
      }
      if (grant.revokedAtIso !== null || store.now().getTime() > Date.parse(grant.expiresAtIso)) {
        throw new AppError('forbidden', '支持代入授权已撤销或已过期')
      }

      await recordAudit(store, {
        tenantId: grant.tenantId,
        actor: { type: 'STAFF', id: grant.staffId },
        action,
        targetType: 'support_access_grant',
        targetId: grant.id,
        metadata: { staffRole: grant.staffRole, reason: grant.reason, readOnly: grant.readOnly },
      })

      return { allowed: true, readOnly: grant.readOnly }
    },

    // ---------------------------------------------------------------- CH-5 / J5-09 租户停用与跨九系统级联清除

    async deactivateAndPurgeTenant(ctx) {
      assertAccessImpl(ctx, 'tenant.delete_export', 'write')
      const { tenant } = requireActiveContext(store, ctx)

      // 先吊销全部活跃认证会话，确保立即下线并统计吊销数量
      const authRevoked = await store.deps.auth.revokeTenantSessions(tenant.id)
      const trackedRevoked = clearTrackedSessionsForTenant(store, tenant.id)
      const revokedSessions = Math.max(authRevoked, trackedRevoked)

      const purgeResult = await store.deps.orchestrator.purgeAll(tenant.id)
      const purgedSystems = purgeResult.results.filter((r) => r.ok).map((r) => r.systemCode)

      if (purgeResult.completed) {
        tenant.status = 'DELETED'
        for (const m of listTenantMemberships(store, tenant.id, 'ACTIVE')) {
          m.status = 'REMOVED'
        }
      }

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'tenant.deactivated_and_purged',
        targetType: 'tenant',
        targetId: tenant.id,
        ip: ctx.ip ?? null,
        metadata: {
          completed: purgeResult.completed,
          revokedSessions,
          purgedSystems,
        },
      })

      return {
        completed: purgeResult.completed,
        revokedSessions,
        purgedSystems,
      }
    },

    getTenant(tenantId) {
      const tenant = store.tenants.get(tenantId)
      return tenant ? cloneTenant(tenant) : null
    },
  }
}
