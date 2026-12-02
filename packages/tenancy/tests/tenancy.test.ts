import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, Permission, Role, TenantContext, WalletGate } from '@platform/core'
import { AppError, PERMISSION_MATRIX, PERMISSIONS, ROLES } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { InquirySummaryView, KybSubmissionInput, TenancyService, TenancyServiceDeps } from '../src/index.ts'
import {
  createTenancyService,
  DEFAULT_FREE_MEMBER_LIMIT,
  INVITE_TTL_MS,
  KYB_REVIEW_INTERVAL_MS,
  OWNERSHIP_TRANSFER_COOLDOWN_MS,
  SUPPORT_GRANT_MAX_MS,
} from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-tenancy-signing-secret'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createTestWalletStore() {
  const balances = new Map<string, number>()
  const chargedKeys = new Map<string, number>()
  const charges: Array<{ tenantId: string; taskKey: string; costMicrosUsd: number; idempotencyKey: string }> = []

  const setBalance = (tenantId: string, micros: number) => {
    balances.set(tenantId, micros)
  }

  const walletForTenant = (tenantId: string): WalletGate => ({
    async hold({ estimateMicrosUsd }) {
      const avail = balances.get(tenantId) ?? 0
      if (avail < estimateMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - estimateMicrosUsd)
      return { holdId: `hold-${tenantId}`, amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge({ taskKey, costMicrosUsd, idempotencyKey }) {
      const dedupKey = `${tenantId}:${idempotencyKey}`
      if (chargedKeys.has(dedupKey)) return
      const avail = balances.get(tenantId) ?? 0
      if (avail < costMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - costMicrosUsd)
      chargedKeys.set(dedupKey, costMicrosUsd)
      charges.push({ tenantId, taskKey, costMicrosUsd, idempotencyKey })
    },
    async available() {
      return { availableMicros: balances.get(tenantId) ?? 0, currency: 'USD' }
    },
  })

  return { balances, charges, setBalance, walletForTenant }
}

function createHarness(opts?: { initialNowMs?: number; kybFeeMicrosUsd?: number; forceManualKybInBeta?: boolean }) {
  let currentNowMs = opts?.initialNowMs ?? Date.parse('2026-11-01T00:00:00.000Z')
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const audit = createTestAuditSink()
  const wallet = createTestWalletStore()

  const deps: TenancyServiceDeps = {
    auth: suite.auth,
    kybScreening: suite.kyb,
    orchestrator: suite.orchestrator,
    audit,
    walletForTenant: wallet.walletForTenant,
    kybFeeMicrosUsd: opts?.kybFeeMicrosUsd ?? 2_000_000,
    now: () => new Date(currentNowMs),
    forceManualKybInBeta: opts?.forceManualKybInBeta ?? false,
  }

  const service = createTenancyService(deps)

  const advanceMs = (ms: number) => {
    currentNowMs += ms
  }

  return {
    service,
    suite,
    audit,
    wallet,
    advanceMs,
    now: () => new Date(currentNowMs),
  }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCodes: AppError['code'] | readonly AppError['code'][]): Promise<AppError> {
  const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes]
  try {
    await fn()
    expect.fail(`expected AppError(${allowed.join('|')}) to be thrown`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(allowed).toContain(appErr.code)
    return appErr
  }
}

async function registerTenantOwner(service: TenancyService, opts: { email: string; userId: string; tenantName: string; tenantSlug: string; ip?: string }) {
  const otp = await service.requestLoginOtp({ email: opts.email, ip: opts.ip ?? '203.0.113.10' })
  const code = otp.codeForLocalDevOnly ?? ''
  const reg = await service.registerWithOtp({
    challengeId: otp.challengeId,
    code,
    userId: opts.userId,
    tenantName: opts.tenantName,
    tenantSlug: opts.tenantSlug,
    idempotencyKey: `reg-${opts.tenantSlug}-${opts.userId}`,
    ip: opts.ip ?? '203.0.113.10',
  })
  const ownerCtx = service.switchTenantContext({
    userId: opts.userId,
    targetTenantId: reg.tenant.id,
    requestId: `req-owner-${opts.userId}`,
  })
  return { ...reg, ownerCtx }
}

async function addMemberWithRole(service: TenancyService, ownerCtx: TenantContext, opts: { userId: string; email: string; role: Exclude<Role, 'OWNER'> }) {
  const invite = await service.inviteMember(ownerCtx, { email: opts.email, role: opts.role })
  const membership = await service.acceptInvite({ inviteId: invite.id, userId: opts.userId, email: opts.email })
  const ctx = service.switchTenantContext({
    userId: opts.userId,
    targetTenantId: ownerCtx.tenantId,
    requestId: `req-${opts.userId}`,
  })
  return { invite, membership, ctx }
}

function buildValidKybInput(overrides?: Partial<KybSubmissionInput>): KybSubmissionInput {
  return {
    registrationCountry: 'MY',
    registrationNumber: '202401001234',
    legalName: 'Pacific Lumina Lighting Sdn Bhd',
    legalRepresentative: 'Tan Wei Ming',
    registeredAddress: '18 Jalan Ampang, Kuala Lumpur, MY',
    operatingAddress: '18 Jalan Ampang, Kuala Lumpur, MY',
    beneficialOwners: [
      {
        name: 'Tan Wei Ming',
        nationality: 'MY',
        residencyCountry: 'MY',
        ownershipPercent: 65,
      },
    ],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: 'kyb/enc/ssm-cert-001.bin',
        retainUntilIso: '2031-11-01T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: 'kyb-submit-001',
    ...overrides,
  }
}

describe('A1 注册、OTP 登录、限流与步进重认证', () => {
  it('OTP 注册创建 T0 租户、OWNER 成员、有效会话并驱动九系统幂等开户', async () => {
    const { service, suite, audit } = createHarness()
    const otp = await service.requestLoginOtp({ email: 'owner@lumina.example', ip: '198.51.100.1' })

    expect(otp.challengeId).toBeTruthy()
    expect(otp.codeForLocalDevOnly).toMatch(/^\d{6}$/)

    const res = await service.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'user-owner-1',
      tenantName: 'Lumina Lighting',
      tenantSlug: 'lumina-lighting',
      idempotencyKey: 'idem-reg-1',
      ip: '198.51.100.1',
    })

    expect(res.tenant.trustLevel).toBe('T0')
    expect(res.tenant.hasCompletedFirstTopup).toBe(false)
    expect(res.tenant.freeMemberLimit).toBe(DEFAULT_FREE_MEMBER_LIMIT)
    expect(res.tenant.status).toBe('ACTIVE')
    expect(res.owner.role).toBe('OWNER')
    expect(res.owner.tenantId).toBe(res.tenant.id)
    expect(res.owner.status).toBe('ACTIVE')
    expect(res.sessionTokenHash).toBeTruthy()

    expect(res.sessionToken).toBeTruthy()
    const verifiedSession = await suite.auth.verifySession(res.sessionToken)
    expect(verifiedSession).toEqual({ tenantId: res.tenant.id, userId: 'user-owner-1' })
    expect(await suite.auth.verifySession(res.sessionTokenHash)).toBeNull()

    expect(res.externalMappings.length).toBeGreaterThanOrEqual(8)
    expect(res.externalMappings.every((m) => m.tenantId === res.tenant.id && m.status === 'ACTIVE')).toBe(true)
    expect(suite.orchestrator.getMappings(res.tenant.id).length).toBe(res.externalMappings.length)
    expect(audit.entries.length).toBeGreaterThanOrEqual(1)
  })

  it('登录 OTP 返回有效会话与完整 TenantContext，并拒绝重复注册冲突 slug', async () => {
    const { service, suite } = createHarness()
    const reg = await registerTenantOwner(service, {
      email: 'alice@example.com',
      userId: 'user-alice',
      tenantName: 'Alice Co',
      tenantSlug: 'alice-co',
    })

    const loginOtp = await service.requestLoginOtp({ email: 'alice@example.com', ip: '198.51.100.2' })
    const loggedIn = await service.loginWithOtp({
      challengeId: loginOtp.challengeId,
      code: loginOtp.codeForLocalDevOnly ?? '',
      userId: 'user-alice',
      tenantId: reg.tenant.id,
      ip: '198.51.100.2',
    })

    expect(loggedIn.context.tenantId).toBe(reg.tenant.id)
    expect(loggedIn.context.userId).toBe('user-alice')
    expect(loggedIn.context.role).toBe('OWNER')
    expect(loggedIn.context.trustLevel).toBe('T0')
    expect(await suite.auth.verifySession(loggedIn.sessionToken)).toEqual({
      tenantId: reg.tenant.id,
      userId: 'user-alice',
    })

    const dupOtp = await service.requestLoginOtp({ email: 'bob@example.com', ip: '198.51.100.3' })
    await expectAppError(
      () =>
        service.registerWithOtp({
          challengeId: dupOtp.challengeId,
          code: dupOtp.codeForLocalDevOnly ?? '',
          userId: 'user-bob',
          tenantName: 'Bob Co',
          tenantSlug: 'alice-co',
          idempotencyKey: 'idem-reg-dup',
        }),
      'conflict',
    )
  })

  it('同 IP 或同邮箱高频请求 OTP 触发 rate_limited 限速', async () => {
    const { service } = createHarness()

    let ipRateLimited = false
    for (let i = 0; i < 20; i += 1) {
      try {
        await service.requestLoginOtp({ email: `flood-${i}@example.com`, ip: '203.0.113.99' })
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('rate_limited')
        ipRateLimited = true
        break
      }
    }
    expect(ipRateLimited).toBe(true)

    let emailRateLimited = false
    for (let i = 0; i < 20; i += 1) {
      try {
        await service.requestLoginOtp({ email: 'target-victim@example.com', ip: `192.0.2.${10 + i}` })
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('rate_limited')
        emailRateLimited = true
        break
      }
    }
    expect(emailRateLimited).toBe(true)
  })

  it('连续输错 OTP 达到上限后在第 6 次左右触发 rate_limited 拦截撞库', async () => {
    const { service } = createHarness()
    const reg = await registerTenantOwner(service, {
      email: 'victim@example.com',
      userId: 'user-victim',
      tenantName: 'Victim Co',
      tenantSlug: 'victim-co',
    })

    const otp = await service.requestLoginOtp({ email: 'victim@example.com', ip: '198.51.100.55' })
    const wrongCode = otp.codeForLocalDevOnly === '000000' ? '111111' : '000000'

    let blockedAtAttempt = -1
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      try {
        await service.loginWithOtp({
          challengeId: otp.challengeId,
          code: wrongCode,
          userId: 'user-victim',
          tenantId: reg.tenant.id,
          ip: '198.51.100.55',
        })
        expect.fail('wrong OTP should not succeed')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        const appErr = err as AppError
        if (appErr.code === 'rate_limited') {
          blockedAtAttempt = attempt
          break
        }
        expect(['unauthenticated', 'validation_failed']).toContain(appErr.code)
      }
    }

    expect(blockedAtAttempt).toBeGreaterThanOrEqual(3)
    expect(blockedAtAttempt).toBeLessThanOrEqual(8)
  })

  it('敏感操作步进重认证：未验证或超过有效期（默认 600s）均抛 unauthenticated', async () => {
    const { service, advanceMs } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'stepup@example.com',
      userId: 'user-stepup',
      tenantName: 'StepUp Co',
      tenantSlug: 'stepup-co',
    })

    // 未做过步进重认证时直接拒绝
    await expectAppError(() => service.assertStepUpFresh(ownerCtx), 'unauthenticated')

    await service.recordStepUpAuth(ownerCtx)
    expect(() => service.assertStepUpFresh(ownerCtx)).not.toThrow()
    expect(() => service.assertStepUpFresh(ownerCtx, 600)).not.toThrow()

    // 推进 601 秒后超出默认 600 秒窗口
    advanceMs(601 * 1000)
    await expectAppError(() => service.assertStepUpFresh(ownerCtx), 'unauthenticated')
    // 若传入更宽的 900 秒窗口仍有效，超出 900 秒后再失效
    expect(() => service.assertStepUpFresh(ownerCtx, 900)).not.toThrow()
    advanceMs(300 * 1000)
    await expectAppError(() => service.assertStepUpFresh(ownerCtx, 900), 'unauthenticated')
  })

  it('registerWithOtp 同幂等键重放不重复建租户，非成员登录他租户抛 not_found / forbidden', async () => {
    const { service } = createHarness()
    const otp1 = await service.requestLoginOtp({ email: 'idem@example.com', ip: '198.51.100.81' })
    const first = await service.registerWithOtp({
      challengeId: otp1.challengeId,
      code: otp1.codeForLocalDevOnly ?? '',
      userId: 'u-idem-1',
      tenantName: 'Idem Co',
      tenantSlug: 'idem-co',
      idempotencyKey: 'same-reg-idem',
      ip: '198.51.100.81',
    })
    const replay = await service.registerWithOtp({
      challengeId: otp1.challengeId,
      code: otp1.codeForLocalDevOnly ?? '',
      userId: 'u-idem-1',
      tenantName: 'Idem Co',
      tenantSlug: 'idem-co',
      idempotencyKey: 'same-reg-idem',
      ip: '198.51.100.81',
    })
    expect(replay.tenant.id).toBe(first.tenant.id)
    expect(replay.owner.id).toBe(first.owner.id)

    const otherTenant = await registerTenantOwner(service, {
      email: 'stranger@example.com',
      userId: 'u-stranger',
      tenantName: 'Stranger Co',
      tenantSlug: 'stranger-co',
    })

    const loginOtp = await service.requestLoginOtp({ email: 'idem@example.com', ip: '198.51.100.82' })
    await expectAppError(
      () =>
        service.loginWithOtp({
          challengeId: loginOtp.challengeId,
          code: loginOtp.codeForLocalDevOnly ?? '',
          userId: 'u-idem-1',
          tenantId: otherTenant.tenant.id,
        }),
      ['not_found', 'forbidden'],
    )
  })
})

describe('A2 组织权限矩阵、成员生命周期、所有权转让与支持代入', () => {
  it('遍历全量 ROLES × PERMISSIONS 矩阵，严格执行 G 授权与 FINANCE psp.manage 所有者同意', async () => {
    const { service } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'matrix-owner@example.com',
      userId: 'u-owner',
      tenantName: 'Matrix Co',
      tenantSlug: 'matrix-co',
    })

    const roleContexts = new Map<Role, { ctx: TenantContext; membershipId: string }>([['OWNER', { ctx: ownerCtx, membershipId: ownerCtx.membershipId }]])

    for (const role of ['ADMIN', 'EDITOR', 'SALES', 'FINANCE'] as const) {
      const m = await addMemberWithRole(service, ownerCtx, {
        userId: `u-${role.toLowerCase()}`,
        email: `${role.toLowerCase()}@example.com`,
        role,
      })
      roleContexts.set(role, { ctx: m.ctx, membershipId: m.membership.id })
    }

    // 免费上限默认 5 人（1 OWNER + 4 成员），在独立租户中挂载 VIEWER 以完成 6 角色全矩阵校验
    const { ownerCtx: viewerTenantOwnerCtx } = await registerTenantOwner(service, {
      email: 'matrix-viewer-owner@example.com',
      userId: 'u-viewer-owner',
      tenantName: 'Matrix Viewer Co',
      tenantSlug: 'matrix-viewer-co',
    })
    const viewerMember = await addMemberWithRole(service, viewerTenantOwnerCtx, {
      userId: 'u-viewer',
      email: 'viewer@example.com',
      role: 'VIEWER',
    })
    roleContexts.set('VIEWER', { ctx: viewerMember.ctx, membershipId: viewerMember.membership.id })

    // 1. 全量矩阵交叉校验
    for (const role of ROLES) {
      const entry = roleContexts.get(role)
      expect(entry).toBeDefined()
      const ctx = entry?.ctx as TenantContext
      for (const permission of PERMISSIONS) {
        const mark = PERMISSION_MATRIX[permission].marks[role]
        if (mark === 'W') {
          if (role === 'FINANCE' && permission === 'psp.manage') {
            await expectAppError(() => service.assertAccess(ctx, permission, 'write'), 'forbidden')
            expect(() => service.assertAccess(ctx, permission, 'write', { ownerConsented: true })).not.toThrow()
          } else {
            expect(() => service.assertAccess(ctx, permission, 'read')).not.toThrow()
            expect(() => service.assertAccess(ctx, permission, 'write')).not.toThrow()
          }
        } else if (mark === 'R') {
          expect(() => service.assertAccess(ctx, permission, 'read')).not.toThrow()
          await expectAppError(() => service.assertAccess(ctx, permission, 'write'), 'forbidden')
        } else {
          // '-' 或未单独授权的 'G'
          await expectAppError(() => service.assertAccess(ctx, permission, 'read'), 'forbidden')
          await expectAppError(() => service.assertAccess(ctx, permission, 'write'), 'forbidden')
        }
      }
    }

    // 2. G 格权限经 OWNER/ADMIN 单独授权后放行
    const editor = roleContexts.get('EDITOR')
    const sales = roleContexts.get('SALES')
    const admin = roleContexts.get('ADMIN')
    if (!editor || !sales || !admin) {
      throw new Error('missing role context')
    }

    // 非法授权方（EDITOR）不能调用 grantExtraPermission
    await expectAppError(() => service.grantExtraPermission(editor.ctx, { targetMembershipId: sales.membershipId, permission: 'quote.send' }), 'forbidden')

    // 不可授权格（-）不能通过 grantExtraPermission 越权授予
    await expectAppError(
      () => service.grantExtraPermission(ownerCtx, { targetMembershipId: editor.membershipId, permission: 'member.manage' as Permission }),
      ['forbidden', 'invalid_input'],
    )

    await service.grantExtraPermission(ownerCtx, { targetMembershipId: editor.membershipId, permission: 'site.publish' })
    const refreshedEditorCtx = service.switchTenantContext({
      userId: 'u-editor',
      targetTenantId: ownerCtx.tenantId,
      requestId: 'req-editor-refreshed',
    })
    expect(() => service.assertAccess(refreshedEditorCtx, 'site.publish', 'write')).not.toThrow()

    await service.grantExtraPermission(admin.ctx, { targetMembershipId: sales.membershipId, permission: 'quote.send' })
    const refreshedSalesCtx = service.switchTenantContext({
      userId: 'u-sales',
      targetTenantId: ownerCtx.tenantId,
      requestId: 'req-sales-refreshed',
    })
    expect(() => service.assertAccess(refreshedSalesCtx, 'quote.send', 'write')).not.toThrow()
  })

  it('成员邮箱邀请 7 天有效，过期后 acceptInvite 抛 invalid_state', async () => {
    const { service, advanceMs } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'inv-owner@example.com',
      userId: 'u-inv-owner',
      tenantName: 'Invite Co',
      tenantSlug: 'invite-co',
    })

    const validInvite = await service.inviteMember(ownerCtx, { email: 'm1@example.com', role: 'EDITOR' })
    expect(validInvite.status).toBe('PENDING')
    expect(Date.parse(validInvite.expiresAtIso) - Date.parse(validInvite.createdAtIso)).toBe(INVITE_TTL_MS)

    const accepted = await service.acceptInvite({ inviteId: validInvite.id, userId: 'u-m1', email: 'm1@example.com' })
    expect(accepted.status).toBe('ACTIVE')
    expect(accepted.role).toBe('EDITOR')

    const expiredInvite = await service.inviteMember(ownerCtx, { email: 'm2@example.com', role: 'SALES' })
    advanceMs(INVITE_TTL_MS + 1000)

    await expectAppError(() => service.acceptInvite({ inviteId: expiredInvite.id, userId: 'u-m2', email: 'm2@example.com' }), 'invalid_state')
  })

  it('活跃成员达到免费上限（默认 5）时继续邀请抛 precondition_failed，移除后恢复名额', async () => {
    const { service } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'cap-owner@example.com',
      userId: 'u-cap-owner',
      tenantName: 'Cap Co',
      tenantSlug: 'cap-co',
    })

    // 已有 1 个 OWNER，再加 4 个成员凑满 5 个活跃成员
    const addedIds: string[] = []
    for (let i = 1; i <= 4; i += 1) {
      const m = await addMemberWithRole(service, ownerCtx, {
        userId: `u-cap-${i}`,
        email: `cap-${i}@example.com`,
        role: 'VIEWER',
      })
      addedIds.push(m.membership.id)
    }

    await expectAppError(() => service.inviteMember(ownerCtx, { email: 'cap-overflow@example.com', role: 'SALES' }), 'precondition_failed')

    // 移除 1 名成员后腾出名额，可再次邀请
    const firstAddedId = addedIds[0]
    if (!firstAddedId) throw new Error('expected first added membership id')
    await service.removeMember(ownerCtx, { targetMembershipId: firstAddedId })
    const inviteAfterFree = await service.inviteMember(ownerCtx, { email: 'cap-replacement@example.com', role: 'SALES' })
    expect(inviteAfterFree.status).toBe('PENDING')
  })

  it('移除成员立即吊销会话，且禁止移除租户唯一最后一个 OWNER', async () => {
    const { service, suite } = createHarness()
    const { ownerCtx, owner } = await registerTenantOwner(service, {
      email: 'rem-owner@example.com',
      userId: 'u-rem-owner',
      tenantName: 'Remove Co',
      tenantSlug: 'remove-co',
    })

    const sales = await addMemberWithRole(service, ownerCtx, {
      userId: 'u-rem-sales',
      email: 'rem-sales@example.com',
      role: 'SALES',
    })

    const loginOtp = await service.requestLoginOtp({ email: 'rem-sales@example.com', ip: '198.51.100.77' })
    const loginRes = await service.loginWithOtp({
      challengeId: loginOtp.challengeId,
      code: loginOtp.codeForLocalDevOnly ?? '',
      userId: 'u-rem-sales',
      tenantId: ownerCtx.tenantId,
    })
    expect(await suite.auth.verifySession(loginRes.sessionToken)).not.toBeNull()

    const removal = await service.removeMember(ownerCtx, { targetMembershipId: sales.membership.id })
    expect(removal.revokedSessions).toBeGreaterThanOrEqual(1)
    expect(await suite.auth.verifySession(loginRes.sessionToken)).toBeNull()
    expect(service.listUserTenants('u-rem-sales')).toHaveLength(0)

    await expectAppError(
      () =>
        service.switchTenantContext({
          userId: 'u-rem-sales',
          targetTenantId: ownerCtx.tenantId,
          requestId: 'req-after-remove',
        }),
      ['not_found', 'forbidden'],
    )

    // 唯一最后一个 OWNER 不可被移除
    await expectAppError(() => service.removeMember(ownerCtx, { targetMembershipId: owner.id }), 'invalid_state')
  })

  it('所有权转让状态机：发起 -> 接收方确认 -> 24 小时冷静期内拒签 -> 满 24 小时完成并降级原 OWNER 为 ADMIN', async () => {
    const { service, advanceMs, audit } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'xfer-old@example.com',
      userId: 'u-old-owner',
      tenantName: 'Transfer Co',
      tenantSlug: 'transfer-co',
    })
    const admin = await addMemberWithRole(service, ownerCtx, {
      userId: 'u-new-owner',
      email: 'xfer-new@example.com',
      role: 'ADMIN',
    })

    // 非 OWNER 不能发起转让
    await expectAppError(() => service.initiateOwnershipTransfer(admin.ctx, { toMemberUserId: 'u-old-owner' }), 'forbidden')

    const initiated = await service.initiateOwnershipTransfer(ownerCtx, { toMemberUserId: 'u-new-owner' })
    expect(initiated.status).toBe('AWAITING_ACCEPTANCE')
    expect(initiated.fromOwnerUserId).toBe('u-old-owner')
    expect(initiated.toMemberUserId).toBe('u-new-owner')

    const accepted = await service.acceptOwnershipTransfer(admin.ctx, { transferId: initiated.id })
    expect(accepted.status).toBe('IN_COOLDOWN')
    expect(accepted.recipientAcceptedAtIso).toBeTruthy()
    expect(accepted.cooldownEndsAtIso).toBeTruthy()

    // 冷静期未满 24 小时调用 finalize 抛 precondition_failed
    advanceMs(OWNERSHIP_TRANSFER_COOLDOWN_MS - 60_000)
    await expectAppError(() => service.finalizeOwnershipTransfer(ownerCtx, { transferId: initiated.id }), 'precondition_failed')

    // 满 24 小时后完成转让
    advanceMs(120_000)
    const completed = await service.finalizeOwnershipTransfer(ownerCtx, { transferId: initiated.id })
    expect(completed.status).toBe('COMPLETED')

    const oldOwnerCtxAfter = service.switchTenantContext({
      userId: 'u-old-owner',
      targetTenantId: ownerCtx.tenantId,
      requestId: 'req-old-after',
    })
    const newOwnerCtxAfter = service.switchTenantContext({
      userId: 'u-new-owner',
      targetTenantId: ownerCtx.tenantId,
      requestId: 'req-new-after',
    })

    expect(oldOwnerCtxAfter.role).toBe('ADMIN')
    expect(newOwnerCtxAfter.role).toBe('OWNER')
    expect(audit.entries.some((e) => e.tenantId === ownerCtx.tenantId && e.targetId === initiated.id)).toBe(true)
  })

  it('一人多租户列表与切换上下文重算角色权限，跨租户访问非成员租户抛 not_found', async () => {
    const { service } = createHarness()
    const tenantA = await registerTenantOwner(service, {
      email: 'multi@example.com',
      userId: 'u-multi',
      tenantName: 'Tenant Alpha',
      tenantSlug: 'tenant-alpha',
    })
    const tenantB = await registerTenantOwner(service, {
      email: 'owner-b@example.com',
      userId: 'u-owner-b',
      tenantName: 'Tenant Beta',
      tenantSlug: 'tenant-beta',
    })
    const tenantC = await registerTenantOwner(service, {
      email: 'owner-c@example.com',
      userId: 'u-owner-c',
      tenantName: 'Tenant Gamma',
      tenantSlug: 'tenant-gamma',
    })

    const invB = await service.inviteMember(tenantB.ownerCtx, { email: 'multi@example.com', role: 'FINANCE' })
    await service.acceptInvite({ inviteId: invB.id, userId: 'u-multi', email: 'multi@example.com' })

    const memberships = service.listUserTenants('u-multi')
    expect(memberships).toHaveLength(2)
    const rolesByTenant = new Map(memberships.map((m) => [m.tenant.id, m.membership.role]))
    expect(rolesByTenant.get(tenantA.tenant.id)).toBe('OWNER')
    expect(rolesByTenant.get(tenantB.tenant.id)).toBe('FINANCE')

    const ctxOnA = service.switchTenantContext({ userId: 'u-multi', targetTenantId: tenantA.tenant.id, requestId: 'req-sw-a' })
    const ctxOnB = service.switchTenantContext({ userId: 'u-multi', targetTenantId: tenantB.tenant.id, requestId: 'req-sw-b' })
    expect(ctxOnA.role).toBe('OWNER')
    expect(ctxOnB.role).toBe('FINANCE')
    expect(() => service.assertAccess(ctxOnA, 'kyb.manage', 'write')).not.toThrow()
    await expectAppError(() => service.assertAccess(ctxOnB, 'kyb.manage', 'write'), 'forbidden')

    await expectAppError(() => service.switchTenantContext({ userId: 'u-multi', targetTenantId: tenantC.tenant.id, requestId: 'req-sw-c' }), 'not_found')
  })

  it('A2-06 / D2-08 询盘可见范围与脱敏：ASSIGNED_ONLY 下 SALES 只看自己的，VIEWER 隐藏买家联系方式，且隔离跨租户询盘', async () => {
    const { service } = createHarness()
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'inq-owner@example.com',
      userId: 'u-inq-owner',
      tenantName: 'Inq Co',
      tenantSlug: 'inq-co',
    })
    const otherTenant = await registerTenantOwner(service, {
      email: 'other-inq@example.com',
      userId: 'u-other-inq',
      tenantName: 'Other Inq Co',
      tenantSlug: 'other-inq-co',
    })

    const sales1 = await addMemberWithRole(service, ownerCtx, { userId: 'u-sales-1', email: 's1@example.com', role: 'SALES' })
    const viewer = await addMemberWithRole(service, ownerCtx, { userId: 'u-viewer-1', email: 'v1@example.com', role: 'VIEWER' })
    const editor = await addMemberWithRole(service, ownerCtx, { userId: 'u-editor-1', email: 'e1@example.com', role: 'EDITOR' })

    const inquiries: InquirySummaryView[] = [
      {
        id: 'inq-1',
        tenantId: tenant.id,
        assignedToUserId: 'u-sales-1',
        buyerName: 'Buyer One',
        buyerEmail: 'buyer1@acme.com',
        buyerPhone: '+1-555-0101',
        subject: 'LED High Bay Quote',
      },
      {
        id: 'inq-2',
        tenantId: tenant.id,
        assignedToUserId: 'u-sales-2',
        buyerName: 'Buyer Two',
        buyerEmail: 'buyer2@acme.com',
        buyerPhone: '+1-555-0102',
        subject: 'Downlight MOQ',
      },
      {
        id: 'inq-3',
        tenantId: tenant.id,
        assignedToUserId: null,
        buyerName: 'Buyer Three',
        buyerEmail: 'buyer3@acme.com',
        buyerPhone: '+1-555-0103',
        subject: 'Unassigned RFQ',
      },
      {
        id: 'inq-other-tenant',
        tenantId: otherTenant.tenant.id,
        assignedToUserId: 'u-sales-1',
        buyerName: 'Foreign Buyer',
        buyerEmail: 'foreign@other.com',
        buyerPhone: '+44-20-7946-0958',
        subject: 'Cross-tenant leak test',
      },
    ]

    // ALL_SALES 模式下 SALES 可见本租户全部 3 条询盘，且不泄露外租户询盘
    const allSalesList = service.filterVisibleInquiries(sales1.ctx, inquiries)
    expect(allSalesList.map((i) => i.id)).toEqual(['inq-1', 'inq-2', 'inq-3'])
    expect(allSalesList[0]?.buyerEmail).toBe('buyer1@acme.com')

    // 切换为 ASSIGNED_ONLY 后，SALES 只见分配给自己的 inq-1，OWNER 仍看全租户 3 条
    const updated = await service.setInquiryVisibility(ownerCtx, 'ASSIGNED_ONLY')
    expect(updated.inquiryVisibility).toBe('ASSIGNED_ONLY')

    const assignedList = service.filterVisibleInquiries(sales1.ctx, inquiries)
    expect(assignedList).toHaveLength(1)
    expect(assignedList[0]?.id).toBe('inq-1')
    expect(assignedList[0]?.buyerEmail).toBe('buyer1@acme.com')
    expect(assignedList[0]?.buyerPhone).toBe('+1-555-0101')

    const ownerList = service.filterVisibleInquiries(ownerCtx, inquiries)
    expect(ownerList).toHaveLength(3)

    // VIEWER 看到本租户询盘，但 buyerEmail 与 buyerPhone 必须脱敏
    const viewerList = service.filterVisibleInquiries(viewer.ctx, inquiries)
    expect(viewerList).toHaveLength(3)
    for (const item of viewerList) {
      expect(item.buyerEmail).not.toContain('@')
      expect(item.buyerEmail).not.toContain('acme.com')
      expect(item.buyerPhone).not.toContain('555')
    }

    // EDITOR 无 inquiry.view 权限应被拒绝
    await expectAppError(() => service.filterVisibleInquiries(editor.ctx, inquiries), 'forbidden')
  })

  it('A2-08 平台支持代入：仅 OWNER 可批，超 120 分钟截断或拒签，默认 readOnly，审计留痕且过期失效', async () => {
    const { service, advanceMs, audit } = createHarness()
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'sup-owner@example.com',
      userId: 'u-sup-owner',
      tenantName: 'Support Co',
      tenantSlug: 'support-co',
    })
    const admin = await addMemberWithRole(service, ownerCtx, { userId: 'u-sup-admin', email: 'sup-admin@example.com', role: 'ADMIN' })

    // 非 OWNER 无权批准支持代入
    await expectAppError(
      () =>
        service.grantSupportAccess(admin.ctx, {
          staffId: 'staff-1',
          staffRole: 'SUPPORT',
          reason: 'debug ticket',
        }),
      'forbidden',
    )

    // 超过 120 分钟时要么截断至 <= 120 分钟，要么抛 invalid_input
    try {
      const overGrant = await service.grantSupportAccess(ownerCtx, {
        staffId: 'staff-over',
        staffRole: 'SUPPORT',
        reason: 'extended check',
        durationMinutes: 240,
      })
      const ttlMs = Date.parse(overGrant.expiresAtIso) - Date.parse('2026-11-01T00:00:00.000Z')
      expect(ttlMs).toBeLessThanOrEqual(SUPPORT_GRANT_MAX_MS)
      expect(overGrant.readOnly).toBe(true)
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
    }

    const grant = await service.grantSupportAccess(ownerCtx, {
      staffId: 'staff-support-1',
      staffRole: 'SUPPORT',
      reason: 'ticket #4421 DNS troubleshooting',
      durationMinutes: 60,
    })
    expect(grant.readOnly).toBe(true)

    const auditBefore = audit.entries.length
    const access = await service.readWithSupportAccess({
      grantId: grant.id,
      staffId: 'staff-support-1',
      tenantId: tenant.id,
      action: 'support.view_domains',
    })
    expect(access).toEqual({ allowed: true, readOnly: true })
    expect(audit.entries.length).toBe(auditBefore + 1)

    // 其他租户或错误 staffId 拒绝
    await expectAppError(
      () =>
        service.readWithSupportAccess({
          grantId: grant.id,
          staffId: 'staff-other',
          tenantId: tenant.id,
          action: 'support.view_domains',
        }),
      'forbidden',
    )

    // 过期后抛 forbidden
    advanceMs(61 * 60 * 1000)
    await expectAppError(
      () =>
        service.readWithSupportAccess({
          grantId: grant.id,
          staffId: 'staff-support-1',
          tenantId: tenant.id,
          action: 'support.view_domains',
        }),
      'forbidden',
    )
  })
})

describe('A4 企业验证 KYB、信任分级与受控证照访问', () => {
  it('A4-13 / A5-16 未首充禁止提交 KYB，首充后从钱包扣费，余额不足抛 insufficient_balance，且同幂等键只扣一次', async () => {
    const { service, wallet } = createHarness({ kybFeeMicrosUsd: 2_000_000, forceManualKybInBeta: true })
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'kyb-pay@example.com',
      userId: 'u-kyb-pay',
      tenantName: 'KYB Pay Co',
      tenantSlug: 'kyb-pay-co',
    })

    // 未完成首次充值，禁止启动 KYB
    await expectAppError(() => service.submitKybCase(ownerCtx, buildValidKybInput()), 'precondition_failed')

    // 标记已完成首充，但钱包余额不足
    service.markFirstTopupCompleted(tenant.id)
    wallet.setBalance(tenant.id, 500_000)
    await expectAppError(() => service.submitKybCase(ownerCtx, buildValidKybInput()), 'insufficient_balance')

    // 充值后成功提交并扣费，同幂等键重放不重复扣费
    wallet.setBalance(tenant.id, 10_000_000)
    const kybCase = await service.submitKybCase(ownerCtx, buildValidKybInput({ idempotencyKey: 'kyb-idem-1' }))
    expect(wallet.charges).toHaveLength(1)
    expect(wallet.charges[0]?.costMicrosUsd).toBeGreaterThanOrEqual(2_000_000)

    const replayed = await service.submitKybCase(ownerCtx, buildValidKybInput({ idempotencyKey: 'kyb-idem-1' }))
    expect(replayed.id).toBe(kybCase.id)
    expect(wallet.charges).toHaveLength(1)
  })

  it('A4-05 校验 UBO 持股 >= 25% 与必填字段，不合格输入抛 validation_failed / invalid_input', async () => {
    const { service, wallet } = createHarness({ forceManualKybInBeta: true })
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'kyb-ubo@example.com',
      userId: 'u-kyb-ubo',
      tenantName: 'KYB UBO Co',
      tenantSlug: 'kyb-ubo-co',
    })

    service.markFirstTopupCompleted(tenant.id)
    wallet.setBalance(tenant.id, 10_000_000)

    await expectAppError(
      () =>
        service.submitKybCase(
          ownerCtx,
          buildValidKybInput({
            beneficialOwners: [{ name: 'Minority Holder', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 15 }],
            idempotencyKey: 'kyb-ubo-bad-1',
          }),
        ),
      ['validation_failed', 'invalid_input'],
    )

    await expectAppError(
      () =>
        service.submitKybCase(
          ownerCtx,
          buildValidKybInput({
            beneficialOwners: [],
            idempotencyKey: 'kyb-ubo-bad-2',
          }),
        ),
      ['validation_failed', 'invalid_input'],
    )

    // 校验失败不应扣费
    expect(wallet.charges).toHaveLength(0)
  })

  it('A4-07 / A4-08 制裁筛查命中评为 HIGH 且不可自动通过；forceManualKybInBeta=true 时低风险也入人工队列', async () => {
    const manualHarness = createHarness({ forceManualKybInBeta: true })
    const cleanTenant = await registerTenantOwner(manualHarness.service, {
      email: 'clean@example.com',
      userId: 'u-clean',
      tenantName: 'Clean MY Co',
      tenantSlug: 'clean-my-co',
    })
    manualHarness.service.markFirstTopupCompleted(cleanTenant.tenant.id)
    manualHarness.wallet.setBalance(cleanTenant.tenant.id, 10_000_000)

    const lowRiskBeta = await manualHarness.service.submitKybCase(cleanTenant.ownerCtx, buildValidKybInput({ idempotencyKey: 'kyb-beta-low' }))
    expect(lowRiskBeta.sanctionHit).toBe(false)
    expect(lowRiskBeta.riskTier).toBe('LOW')
    expect(lowRiskBeta.status).toBe('PENDING_REVIEW')
    expect(manualHarness.service.getTenant(cleanTenant.tenant.id)?.trustLevel).toBe('T0')

    // 非内测开关下：低风险可自动通过到 T1，而制裁命中评为 HIGH 并保留 PENDING_REVIEW
    const autoHarness = createHarness({ forceManualKybInBeta: false })
    const sanctionTenant = await registerTenantOwner(autoHarness.service, {
      email: 'sanction@example.com',
      userId: 'u-sanction',
      tenantName: 'Sanction Test Co',
      tenantSlug: 'sanction-test-co',
    })
    autoHarness.service.markFirstTopupCompleted(sanctionTenant.tenant.id)
    autoHarness.wallet.setBalance(sanctionTenant.tenant.id, 10_000_000)

    const hitCase = await autoHarness.service.submitKybCase(
      sanctionTenant.ownerCtx,
      buildValidKybInput({
        beneficialOwners: [{ name: 'Sanctioned Entity', nationality: 'KP', residencyCountry: 'KP', ownershipPercent: 80 }],
        idempotencyKey: 'kyb-sanction-hit',
      }),
    )
    expect(hitCase.sanctionHit).toBe(true)
    expect(hitCase.riskTier).toBe('HIGH')
    expect(hitCase.status).toBe('PENDING_REVIEW')
    expect(autoHarness.service.getTenant(sanctionTenant.tenant.id)?.trustLevel).toBe('T0')
  })

  it('A4 验收栏硬指标：T0/T1/T2 信任分级能力闸门与员工审批（APPROVE_T1 / APPROVE_T2）', async () => {
    const { service, wallet } = createHarness({ forceManualKybInBeta: true })
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'tier@example.com',
      userId: 'u-tier',
      tenantName: 'Tier Co',
      tenantSlug: 'tier-co',
    })

    // T0 仅允许 subdomain_noindex_publish，高风险能力全部抛 trust_level_required
    expect(() => service.assertTrustCapability(tenant.id, 'subdomain_noindex_publish')).not.toThrow()
    for (const cap of ['custom_domain', 'social_autopublish', 'cert_badge', 'online_payment'] as const) {
      await expectAppError(() => service.assertTrustCapability(tenant.id, cap), 'trust_level_required')
    }

    service.markFirstTopupCompleted(tenant.id)
    wallet.setBalance(tenant.id, 10_000_000)
    const kybCase = await service.submitKybCase(ownerCtx, buildValidKybInput())

    // 无审核权限的 SUPPORT 角色不能审批 KYB
    await expectAppError(
      () =>
        service.reviewKybCaseByStaff({
          staffId: 'staff-sup',
          staffRole: 'SUPPORT',
          tenantId: tenant.id,
          caseId: kybCase.id,
          decision: 'APPROVE_T1',
          reason: 'unauthorized role',
        }),
      'forbidden',
    )

    // REVIEWER 审批 APPROVE_T1 解锁 T1 能力，但 online_payment 仍拒
    const approvedT1 = await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-1',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'APPROVE_T1',
      reason: 'SSM registration and UBO verified',
    })
    expect(approvedT1.status).toBe('APPROVED')
    expect(service.getTenant(tenant.id)?.trustLevel).toBe('T1')

    for (const cap of ['subdomain_noindex_publish', 'custom_domain', 'social_autopublish', 'cert_badge'] as const) {
      expect(() => service.assertTrustCapability(tenant.id, cap)).not.toThrow()
    }
    await expectAppError(() => service.assertTrustCapability(tenant.id, 'online_payment'), 'trust_level_required')

    // APPROVE_T2 解锁在线收款
    await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-1',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'APPROVE_T2',
      reason: 'PSP underwriting completed',
    })
    expect(service.getTenant(tenant.id)?.trustLevel).toBe('T2')
    expect(() => service.assertTrustCapability(tenant.id, 'online_payment')).not.toThrow()
  })

  it('A4-11 受控证照每次读取写入审计日志（含是谁、何时、原因），跨租户读取抛 not_found', async () => {
    const { service, wallet, audit } = createHarness({ forceManualKybInBeta: true })
    const tenantA = await registerTenantOwner(service, {
      email: 'doc-a@example.com',
      userId: 'u-doc-a',
      tenantName: 'Doc A Co',
      tenantSlug: 'doc-a-co',
    })
    const tenantB = await registerTenantOwner(service, {
      email: 'doc-b@example.com',
      userId: 'u-doc-b',
      tenantName: 'Doc B Co',
      tenantSlug: 'doc-b-co',
    })
    const editorA = await addMemberWithRole(service, tenantA.ownerCtx, { userId: 'u-doc-editor', email: 'doc-ed@example.com', role: 'EDITOR' })

    service.markFirstTopupCompleted(tenantA.tenant.id)
    wallet.setBalance(tenantA.tenant.id, 10_000_000)
    const kybCase = await service.submitKybCase(tenantA.ownerCtx, buildValidKybInput())
    const docId = kybCase.documents[0]?.id
    if (!docId) throw new Error('expected kyb document')

    const entriesBefore = audit.entries.length
    const docByStaff = await service.readKybDocument({
      actorId: 'staff-reviewer-9',
      actorKind: 'STAFF',
      tenantId: tenantA.tenant.id,
      documentId: docId,
      reason: 'manual UBO check',
    })
    expect(docByStaff.id).toBe(docId)
    expect(audit.entries.length).toBe(entriesBefore + 1)
    const logEntry = audit.entries[audit.entries.length - 1]
    expect(logEntry?.tenantId).toBe(tenantA.tenant.id)
    expect(logEntry?.targetId).toBe(docId)
    expect(JSON.stringify(logEntry?.metadata)).toContain('manual UBO check')

    // OWNER 自己读取也必须留痕
    await service.readKybDocument({
      actorId: 'u-doc-a',
      actorKind: 'MEMBER',
      tenantId: tenantA.tenant.id,
      documentId: docId,
      reason: 'owner self review',
    })
    expect(audit.entries.length).toBe(entriesBefore + 2)

    // 非 OWNER 成员无权读取 RESTRICTED 证照
    await expectAppError(
      () =>
        service.readKybDocument({
          actorId: editorA.ctx.userId,
          actorKind: 'MEMBER',
          tenantId: tenantA.tenant.id,
          documentId: docId,
          reason: 'curious',
        }),
      'forbidden',
    )

    // 跨租户读取抛 not_found
    await expectAppError(
      () =>
        service.readKybDocument({
          actorId: 'u-doc-b',
          actorKind: 'MEMBER',
          tenantId: tenantB.tenant.id,
          documentId: docId,
          reason: 'cross tenant probe',
        }),
      'not_found',
    )
  })

  it('A4-12 / A4-10 被拒后最多可补件申诉 1 次（第 2 次抛 conflict）；审批满 12 个月复核到期', async () => {
    const { service, wallet, advanceMs } = createHarness({ forceManualKybInBeta: true })
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'appeal@example.com',
      userId: 'u-appeal',
      tenantName: 'Appeal Co',
      tenantSlug: 'appeal-co',
    })

    service.markFirstTopupCompleted(tenant.id)
    wallet.setBalance(tenant.id, 10_000_000)
    const kybCase = await service.submitKybCase(ownerCtx, buildValidKybInput())

    const rejected = await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-2',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'REJECT',
      reason: 'Registration certificate unreadable',
    })
    expect(rejected.status).toBe('REJECTED')
    expect(rejected.rejectionReason).toBe('Registration certificate unreadable')
    expect(service.checkKybReviewDue(tenant.id)).toBe(false)

    // 第 1 次申诉允许
    const appealed = await service.appealKybCase(ownerCtx, {
      caseId: kybCase.id,
      supplementNote: 'Uploaded 600dpi color scan with official stamp',
    })
    expect(appealed.status).toBe('APPEALED')
    expect(appealed.appealUsed).toBe(true)

    // 第 2 次申诉抛 conflict
    await expectAppError(
      () =>
        service.appealKybCase(ownerCtx, {
          caseId: kybCase.id,
          supplementNote: 'second appeal attempt',
        }),
      'conflict',
    )

    // 申诉后审批通过，初始不需要复核；满 12 个月（365 天）后 checkKybReviewDue 返回 true
    const approved = await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-2',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'APPROVE_T1',
      reason: 'Supplement accepted',
    })
    expect(approved.approvedAtIso).toBeTruthy()
    expect(approved.nextReviewDueIso).toBeTruthy()
    expect(service.checkKybReviewDue(tenant.id)).toBe(false)

    advanceMs(KYB_REVIEW_INTERVAL_MS - 60_000)
    expect(service.checkKybReviewDue(tenant.id)).toBe(false)

    advanceMs(120_000)
    expect(service.checkKybReviewDue(tenant.id)).toBe(true)
  })

  it('员工决策 REQUIRE_SUPPLEMENT 使案件进入 NEEDS_SUPPLEMENT 且维持 T0，审核放行后再升 T1', async () => {
    const { service, wallet } = createHarness({ forceManualKybInBeta: true })
    const { ownerCtx, tenant } = await registerTenantOwner(service, {
      email: 'supp@example.com',
      userId: 'u-supp',
      tenantName: 'Supp Co',
      tenantSlug: 'supp-co',
    })

    service.markFirstTopupCompleted(tenant.id)
    wallet.setBalance(tenant.id, 10_000_000)
    const kybCase = await service.submitKybCase(ownerCtx, buildValidKybInput())

    const needsSupp = await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-3',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'REQUIRE_SUPPLEMENT',
      reason: 'Please provide clearer UBO residency proof',
    })
    expect(needsSupp.status).toBe('NEEDS_SUPPLEMENT')
    expect(service.getTenant(tenant.id)?.trustLevel).toBe('T0')

    const approved = await service.reviewKybCaseByStaff({
      staffId: 'staff-rev-3',
      staffRole: 'REVIEWER',
      tenantId: tenant.id,
      caseId: kybCase.id,
      decision: 'APPROVE_T1',
      reason: 'Residency proof verified',
    })
    expect(approved.status).toBe('APPROVED')
    expect(service.getTenant(tenant.id)?.trustLevel).toBe('T1')
  })
})

describe('CH-5 / J5-09 租户停用与跨九系统级联清除', () => {
  it('仅 OWNER 可调用 deactivateAndPurgeTenant，吊销全部会话并驱动跨系统级联删除', async () => {
    const { service, suite, audit } = createHarness()
    const { ownerCtx, tenant, sessionToken } = await registerTenantOwner(service, {
      email: 'purge-owner@example.com',
      userId: 'u-purge-owner',
      tenantName: 'Purge Co',
      tenantSlug: 'purge-co',
    })
    const admin = await addMemberWithRole(service, ownerCtx, { userId: 'u-purge-admin', email: 'purge-admin@example.com', role: 'ADMIN' })

    // 在外部适配器中写入租户数据
    await suite.storage.putObject({
      tenantId: tenant.id,
      path: 'sites/main/index.html',
      body: '<html>hello</html>',
      contentType: 'text/html',
    })
    await suite.edgeKv.putRoute({
      hostname: 'purge-co.example.com',
      tenantId: tenant.id,
      releaseId: 'rel-1',
      storagePrefix: `${tenant.id}/sites/main`,
    })

    // 非 OWNER 调用直接抛 forbidden，且外部数据未被清除
    await expectAppError(() => service.deactivateAndPurgeTenant(admin.ctx), 'forbidden')
    expect(await suite.storage.hasAnyTenantData(tenant.id)).toBe(true)

    const result = await service.deactivateAndPurgeTenant(ownerCtx)
    expect(result.completed).toBe(true)
    expect(result.revokedSessions).toBeGreaterThanOrEqual(1)
    expect(result.purgedSystems.length).toBeGreaterThanOrEqual(8)
    expect(result.purgedSystems).toContain('logto')
    expect(result.purgedSystems).toContain('cloudflare-r2')
    expect(result.purgedSystems).toContain('cloudflare-kv')

    expect(service.getTenant(tenant.id)?.status).toBe('DELETED')
    expect(await suite.auth.verifySession(sessionToken)).toBeNull()
    expect(await suite.storage.hasAnyTenantData(tenant.id)).toBe(false)
    expect(await suite.edgeKv.hasAnyTenantData(tenant.id)).toBe(false)
    expect(suite.orchestrator.getMappings(tenant.id).every((m) => m.status === 'DELETED')).toBe(true)
    expect(audit.entries.some((e) => e.tenantId === tenant.id && e.targetId === tenant.id)).toBe(true)
  })

  it('租户已 DELETED 后 assertAccess 拒绝所有操作，且查询不存在租户 getTenant 返回 null', async () => {
    const { service } = createHarness()
    const { ownerCtx } = await registerTenantOwner(service, {
      email: 'deleted-guard@example.com',
      userId: 'u-deleted-guard',
      tenantName: 'Deleted Guard Co',
      tenantSlug: 'deleted-guard-co',
    })

    expect(service.getTenant('non-existent-tenant-id')).toBeNull()
    await service.deactivateAndPurgeTenant(ownerCtx)

    await expectAppError(() => service.assertAccess(ownerCtx, 'fact.manage', 'write'), ['forbidden', 'invalid_state'])
    await expectAppError(() => service.assertAccess(ownerCtx, 'fact.manage', 'read'), ['forbidden', 'invalid_state'])
  })
})
