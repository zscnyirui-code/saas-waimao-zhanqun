// CH-6 / M-H7 / M-F2 / M-F3 独立锁定验收套件（沙盒端到端闭环 + 权限/确认卡/跨租户隔离/审计留痕）。

import { type Actor, factRef, fromMajor, type ResolvableFact, type Role, type TenantContext } from '@platform/core'
import {
  computeTextSimilarity,
  evaluateSocialPublishGates,
  type SocialGateContext,
  type SocialPostCandidate,
  type StandingGrantSnapshot,
} from '@platform/guards'
import { createAutopilotGuard, type StandingGrantRecord, type TenantAutonomyState } from '@platform/workflows'
import { describe, expect, it } from 'vitest'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '../src/index.ts'

const FIXED_NOW = new Date('2026-12-21T12:00:00.000Z')
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

async function setupTenant(runtime: PlatformBackendRuntime, slug: string, email: string, userId: string) {
  const otp = await runtime.tenancy.requestLoginOtp({ email, ip: '203.0.113.10' })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: `Tenant ${slug}`,
    tenantSlug: slug,
    idempotencyKey: `reg-${slug}-${userId}`,
    ip: '203.0.113.10',
  })
  const ownerCtx = runtime.tenancy.switchTenantContext({
    userId,
    targetTenantId: reg.tenant.id,
    requestId: `req-${userId}`,
  })
  await runtime.wallet.topup({
    tenantId: reg.tenant.id,
    amount: fromMajor('50.00', 'USD'),
    channel: 'AIRWALLEX',
    idempotencyKey: `topup-${slug}`,
  })
  runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
  const kyb = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: `REG-${slug}`,
    legalName: `Legal ${slug} Sdn Bhd`,
    legalRepresentative: 'Test Representative',
    registeredAddress: '10 Jalan Sultan, KL',
    operatingAddress: '10 Jalan Sultan, KL',
    beneficialOwners: [{ name: 'Test Representative', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: `enc/kyb/${slug}.pdf`,
        retainUntilIso: '2031-12-31T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: `kyb-${slug}`,
  })
  if (kyb.status !== 'APPROVED') {
    await runtime.tenancy.reviewKybCaseByStaff({
      staffId: 'staff-rev-acc',
      staffRole: 'REVIEWER',
      tenantId: reg.tenant.id,
      caseId: kyb.id,
      decision: 'APPROVE_T1',
      reason: 'Acceptance test KYB approval',
    })
  }
  return { ...reg, ownerCtx }
}

async function addMemberContext(
  runtime: PlatformBackendRuntime,
  ownerCtx: TenantContext,
  opts: { userId: string; email: string; role: Exclude<Role, 'OWNER'> },
): Promise<TenantContext> {
  const invite = await runtime.tenancy.inviteMember(ownerCtx, {
    email: opts.email,
    role: opts.role,
  })
  await runtime.tenancy.acceptInvite({
    inviteId: invite.id,
    userId: opts.userId,
    email: opts.email,
  })
  return runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: ownerCtx.tenantId,
    requestId: `req-${opts.userId}`,
  })
}

async function createConfirmedFact(runtime: PlatformBackendRuntime, tenantId: string, userId: string, attributeKey: string, n: number, unit: string) {
  const aiActor: Actor = { type: 'AI', id: 'intake.extract' }
  const humanActor: Actor = { type: 'USER', id: userId }
  const draft = await runtime.catalogFacts.createCandidateFact({
    tenantId,
    actor: aiActor,
    subjectType: 'PRODUCT',
    subjectId: uuid(0x9000 + n),
    attributeKey,
    value: { t: 'number', n, unit },
    sourceKind: 'MERCHANT_INPUT',
    validUntil: null,
  })
  const { confirmed } = await runtime.catalogFacts.confirmFact({
    tenantId,
    actor: humanActor,
    factId: draft.id,
    confirmedAtIso: FIXED_NOW.toISOString(),
  })
  return confirmed
}

describe('CH-6 / M-F2 / M-F3 端到端沙箱闭环验收', () => {
  it('签署常设授权 → F1 连接社媒 → F2 生成事实绑定周计划 → F3 七道闸门全过 → 沙箱发帖回执 → 一键暂停立即拦截', async () => {
    const runtime = createPlatformBackendRuntime({ now: () => FIXED_NOW })
    const { tenant, owner, ownerCtx } = await setupTenant(runtime, 'ch6-acc-a', 'ch6-acc-a@example.com', 'u-ch6-acc-a')

    // 1. 常设授权（F3-01 / H6）
    const grant: StandingGrantRecord = {
      id: uuid(0x7001),
      tenantId: tenant.id,
      action: 'social.post',
      status: 'ACTIVE',
      signedAtIso: '2026-12-01T00:00:00.000Z',
      expiresAtIso: '2027-03-01T00:00:00.000Z',
      scope: { platform: 'linkedin', locale: 'en' },
      maxUses: 10,
      usedCount: 0,
    }
    let autonomyState: TenantAutonomyState = {
      tenantId: tenant.id,
      pausedAll: false,
      pausedActions: new Set(),
      platformPaused: false,
      grants: [grant],
    }
    const guard = createAutopilotGuard(
      () => autonomyState,
      () => FIXED_NOW.toISOString(),
    )
    const initialCheck = await guard.check({ action: 'social.post', scope: { platform: 'linkedin', locale: 'en' } })
    expect(initialCheck.allowed).toBe(true)
    expect(initialCheck.grantId).toBe(grant.id)

    // 2. F1 连接社媒账号
    const account = runtime.growthOps.connectSocialAccount({
      tenantId: tenant.id,
      platform: 'linkedin',
      handle: '@ch6-acc-lighting',
      tokenExpiresAtIso: '2027-06-01T00:00:00.000Z',
    })
    expect(account.status).toBe('CONNECTED')

    // 3. F2 仅引用已确认事实生成周内容计划，校验多样性（F2-01..F2-09）
    const factA = await createConfirmedFact(runtime, tenant.id, owner.userId, 'luminous_flux', 18000, 'lm')
    const factB = await createConfirmedFact(runtime, tenant.id, owner.userId, 'warranty_years', 5, 'years')
    const lightingPack = runtime.industryRegistry.get('lighting')
    expect(lightingPack).not.toBeNull()

    const slots = runtime.growthOps.generateWeeklyContentPlan({
      tenantId: tenant.id,
      platforms: ['linkedin'],
      pillars: lightingPack?.contentPillars ?? [{ code: 'PRODUCT_SPEC', labels: { 'zh-CN': '产品参数', en: 'Product Specifications' } }],
      confirmedFacts: [factA, factB],
      weekStartIso: '2026-12-21T00:00:00.000Z',
    })
    expect(slots.length).toBeGreaterThan(0)
    const confirmedIdSet = new Set([factA.id, factB.id])
    expect(slots.every((s) => s.status === 'PLANNED' && confirmedIdSet.has(s.sourceFactId))).toBe(true)

    for (let i = 0; i < slots.length; i++) {
      const slotA = slots[i]
      if (!slotA) continue
      for (let j = i + 1; j < slots.length; j++) {
        const slotB = slots[j]
        if (!slotB) continue
        const a = `${slotA.platform} ${slotA.pillarCode} ${slotA.sourceFactId}`
        const b = `${slotB.platform} ${slotB.pillarCode} ${slotB.sourceFactId}`
        if (slotA.pillarCode !== slotB.pillarCode || slotA.sourceFactId !== slotB.sourceFactId) {
          expect(computeTextSimilarity(a, b)).toBeLessThan(0.95)
        }
      }
    }

    // 4. F3 七道程序闸门全通过
    const snapshot = await runtime.catalogFacts.readerForTenant(tenant.id).getMany([factA.id, factB.id])
    const factsMap = new Map<string, ResolvableFact>()
    for (const [id, rec] of snapshot) {
      factsMap.set(id, { status: rec.status, valid_until: rec.validUntil, value: rec.value })
    }
    const grantSnapshot: StandingGrantSnapshot = {
      id: grant.id,
      status: 'ACTIVE',
      platforms: ['linkedin'],
      allowedContentTypes: ['product_showcase'],
      allowedLocales: ['en'],
      weeklyLimit: 10,
      publishedThisWeek: 0,
      allowAiEditedMedia: false,
      validUntilDate: '2027-03-01',
      allowedHoursUtc: [0, 23],
    }
    const candidate: SocialPostCandidate = {
      postId: uuid(0x7101),
      tenantId: tenant.id,
      platform: 'linkedin',
      contentType: 'product_showcase',
      locale: 'en',
      text: 'Industrial high bay fixtures with verified lumen performance and durable aluminum housing for warehouses.',
      hashtags: ['#lighting', '#industrial'],
      structuredContent: { lumenSpec: factRef(factA.id), warranty: factRef(factB.id) },
      hasCommercialDisclosure: false,
      isPromotional: false,
      hasAiDisclosureInText: false,
      media: [
        {
          id: uuid(0x7201),
          kind: 'image',
          width: 1200,
          height: 1200,
          origin: 'MERCHANT',
          aiEdited: false,
          isPrimaryProductImage: true,
          hasUnauthorizedFace: false,
          hasThirdPartyLogo: false,
        },
      ],
      idempotencyKey: 'ch6-acc-post-1',
      rewriteAttempt: 0,
    }
    const gateCtx: SocialGateContext = {
      today: '2026-12-21',
      nowUtcHour: 12,
      facts: factsMap,
      allowedDomains: ['ch6-social.example.com'],
      recentTenantPosts: [],
      recentCrossTenantPosts: [],
      walletAvailableMicros: 50_000_000,
      monthlySocialBudgetRemainingMicros: 20_000_000,
      estimatedPostCostMicros: 500_000,
      platformDailyLimit: 5,
      platformPublishedToday: 0,
      xPrepaidBalanceMicros: 10_000_000,
      xPerPostCostMicros: 50_000,
      usedIdempotencyKeys: new Set(),
      tenantBlackoutDates: new Set(),
      tenantPausedAll: false,
      platformEmergencyPaused: false,
      grant: grantSnapshot,
      accountHealthy: true,
      consecutiveFailures: 0,
      tenantTrustLevel: 'T1',
      initialConfirmRequiredCount: 10,
      confirmedPublishedCount: 15,
      humanConfirmedThisPost: false,
    }

    const verdict = evaluateSocialPublishGates(candidate, gateCtx)
    expect(verdict.allowed).toBe(true)
    expect(verdict.gates.length).toBe(7)
    expect(verdict.blockedBy).toEqual([])

    // 5. 沙箱发帖回执 + 审计链完整性
    const receipt = await runtime.adapters.social.publishPost({
      tenantId: tenant.id,
      platform: 'linkedin',
      text: candidate.text,
      idempotencyKey: candidate.idempotencyKey,
    })
    expect(receipt.post.sandbox).toBe(true)
    expect(receipt.post.delivery).toBe('PUBLISHED')
    expect(receipt.post.externalPostId.length).toBeGreaterThan(0)
    expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)

    // 6. 一键暂停（F3-13）与撤销授权后立即拦截
    autonomyState = { ...autonomyState, pausedAll: true }
    const pausedCheck = await guard.check({ action: 'social.post', scope: { platform: 'linkedin', locale: 'en' } })
    expect(pausedCheck.allowed).toBe(false)

    autonomyState = { ...autonomyState, pausedAll: false, grants: [{ ...grant, status: 'REVOKED' }] }
    const revokedCheck = await guard.check({ action: 'social.post', scope: { platform: 'linkedin', locale: 'en' } })
    expect(revokedCheck.allowed).toBe(false)

    // 跨租户隔离：另一租户无法读取本租户确认事实与审计记录
    const { tenant: tenantB } = await setupTenant(runtime, 'ch6-acc-b', 'ch6-acc-b@example.com', 'u-ch6-acc-b')
    const crossFacts = await runtime.catalogFacts.readerForTenant(tenantB.id).getMany([factA.id, factB.id])
    expect(crossFacts.size).toBe(0)
    expect(runtime.growthOps.auditLedger.queryForTenant(tenantB.id).some((r) => r.tenantId === tenant.id)).toBe(false)
    expect(ownerCtx.tenantId).not.toBe(tenantB.id)
  })
})

describe('M-H7 经营助手（H7-01..H7-08）独立验收', () => {
  it('RBAC 严格继承、写操作必走确认卡、只读零副作用、跨租户隔离、PII 脱敏与审计留痕', async () => {
    const runtime = createPlatformBackendRuntime({ now: () => FIXED_NOW })
    const { tenant: tenantA, ownerCtx: ownerA } = await setupTenant(runtime, 'h7-acc-a', 'h7-acc-a@example.com', 'u-h7-acc-a')
    const { ownerCtx: ownerB } = await setupTenant(runtime, 'h7-acc-b', 'h7-acc-b@example.com', 'u-h7-acc-b')

    const viewerCtx = await addMemberContext(runtime, ownerA, {
      userId: 'u-h7-viewer',
      email: 'h7-viewer@example.com',
      role: 'VIEWER',
    })
    const editorCtx = await addMemberContext(runtime, ownerA, {
      userId: 'u-h7-editor',
      email: 'h7-editor@example.com',
      role: 'EDITOR',
    })

    // H7-02/H7-04: VIEWER 可只读查询统计，零副作用
    const analyticsRes = await runtime.orchestration.handleMerchantAssistantTurn(viewerCtx, {
      utterance: 'Show me this week analytics and conversion rate',
    })
    expect(analyticsRes.intent).toBe('QUERY_ANALYTICS')
    expect(analyticsRes.mode).toBe('DIRECT_READONLY_ANSWER')
    expect(analyticsRes.confirmationCard).toBeNull()

    // H7-04: VIEWER 发布网站/改站/发报价全部被拒
    await expect(runtime.orchestration.handleMerchantAssistantTurn(viewerCtx, { utterance: '立即正式发布上线网站' })).rejects.toThrow()
    await expect(runtime.orchestration.handleMerchantAssistantTurn(viewerCtx, { utterance: 'Approve and send the quote to buyer' })).rejects.toThrow()

    // H7-03: 未知/越界指令克制拒答
    const refuseRes = await runtime.orchestration.handleMerchantAssistantTurn(viewerCtx, {
      utterance: '帮我预测明天比特币价格',
    })
    expect(refuseRes.intent).toBe('UNKNOWN_UNSUPPORTED')
    expect(refuseRes.mode).toBe('UNSUPPORTED_REFUSAL')
    expect(refuseRes.confirmationCard).toBeNull()

    // H7-07: 对话中买家邮箱/电话自动脱敏（EDITOR 无 inquiry.reply 权限被拒，OWNER 放行并脱敏）
    await expect(
      runtime.orchestration.handleMerchantAssistantTurn(editorCtx, {
        utterance: '请起草询盘回复给 buyer@example.com 电话 +1 555 234 5678',
      }),
    ).rejects.toThrow()
    const piiRes = await runtime.orchestration.handleMerchantAssistantTurn(ownerA, {
      utterance: '请起草询盘回复给 buyer@example.com 电话 +1 555 234 5678',
    })
    expect(piiRes.intent).toBe('DRAFT_INQUIRY_REPLY')
    expect(piiRes.redactedPromptPreview).not.toContain('buyer@example.com')
    expect(piiRes.redactedPromptPreview).not.toContain('234 5678')

    // H7-05: 写操作（发布网站）必须生成确认卡，未确认不生效；EDITOR 无 site.publish 权限不能代点确认；跨租户不能确认
    const publishTurn = await runtime.orchestration.handleMerchantAssistantTurn(ownerA, {
      utterance: '请正式发布网站版本',
    })
    expect(publishTurn.intent).toBe('PUBLISH_SITE_RELEASE')
    expect(publishTurn.mode).toBe('CONFIRMATION_REQUIRED')
    expect(publishTurn.confirmationCard).not.toBeNull()
    if (!publishTurn.confirmationCard) throw new Error('Expected confirmationCard to be present')
    const cardId = publishTurn.confirmationCard.cardId

    await expect(runtime.orchestration.confirmAssistantActionCard(editorCtx, cardId)).rejects.toThrow()
    await expect(runtime.orchestration.confirmAssistantActionCard(ownerB, cardId)).rejects.toThrow()

    const confirmed = await runtime.orchestration.confirmAssistantActionCard(ownerA, cardId)
    expect(confirmed.status).toBe('CONFIRMED_EXECUTED')

    // 重复确认被拒
    await expect(runtime.orchestration.confirmAssistantActionCard(ownerA, cardId)).rejects.toThrow()

    // H7-08: 确认动作写入审计账本且链完整
    expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
    const audits = runtime.growthOps.auditLedger.queryForTenant(tenantA.id)
    expect(audits.some((r) => r.action === 'assistant.action_card_confirmed' && r.targetId === cardId)).toBe(true)
  })
})
