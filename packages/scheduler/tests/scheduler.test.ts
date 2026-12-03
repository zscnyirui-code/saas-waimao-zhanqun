import { type Actor, fromMajor, type TenantContext } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import { createPlatformScheduler, type PlatformScheduler, SCHEDULED_JOB_KEYS, type ScheduledJobKey } from '../src/index.ts'

const INITIAL_ISO = '2026-11-27T09:00:00.000Z'
const TODAY = '2026-11-27'
const HOURS_24_MS = 24 * 60 * 60 * 1000

function createSchedulerHarness(opts?: { initialIso?: string; leaseTtlMs?: number; externalPointedHostnames?: () => readonly string[] }) {
  let currentMs = Date.parse(opts?.initialIso ?? INITIAL_ISO)
  const now = () => new Date(currentMs)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now })
  const knownTenantIds: string[] = []

  const scheduler: PlatformScheduler = createPlatformScheduler({
    runtime,
    getKnownTenantIds: () => [...knownTenantIds],
    ...(opts?.externalPointedHostnames ? { getExternalPointedHostnames: opts.externalPointedHostnames } : {}),
    now,
    ...(opts?.leaseTtlMs !== undefined ? { leaseTtlMs: opts.leaseTtlMs } : {}),
  })

  return {
    runtime,
    scheduler,
    knownTenantIds,
    now,
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    advanceMs: (ms: number) => {
      currentMs += ms
    },
    advanceMinutes: (minutes: number) => {
      currentMs += minutes * 60 * 1000
    },
    advanceHours: (hours: number) => {
      currentMs += hours * 60 * 60 * 1000
    },
    advanceDays: (days: number) => {
      currentMs += days * 24 * 60 * 60 * 1000
    },
  }
}

async function registerTenant(
  runtime: PlatformBackendRuntime,
  knownTenantIds: string[] | null,
  opts: { email: string; userId: string; tenantName: string; tenantSlug: string },
) {
  const otp = await runtime.tenancy.requestLoginOtp({
    email: opts.email,
    ip: '203.0.113.20',
  })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: opts.userId,
    tenantName: opts.tenantName,
    tenantSlug: opts.tenantSlug,
    idempotencyKey: `test-reg-${opts.tenantSlug}-${opts.userId}`,
    ip: '203.0.113.20',
  })
  if (knownTenantIds && !knownTenantIds.includes(reg.tenant.id)) {
    knownTenantIds.push(reg.tenant.id)
  }
  const ownerCtx = runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: reg.tenant.id,
    requestId: `test-req-${opts.userId}`,
  })
  return { ...reg, ownerCtx }
}

async function upgradeTenantTrust(
  runtime: PlatformBackendRuntime,
  ownerCtx: TenantContext,
  opts: {
    legalName: string
    regNumber: string
    decision: 'APPROVE_T1' | 'APPROVE_T2'
    suffix: string
  },
): Promise<TenantContext> {
  await runtime.wallet.topup({
    tenantId: ownerCtx.tenantId,
    amount: fromMajor('50.00', 'USD'),
    channel: 'AIRWALLEX',
    idempotencyKey: `test-topup-${opts.suffix}`,
  })
  runtime.tenancy.markFirstTopupCompleted(ownerCtx.tenantId)

  const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: opts.regNumber,
    legalName: opts.legalName,
    legalRepresentative: 'Tan Wei Ming',
    registeredAddress: '10 Jalan Sultan Ismail, KL',
    operatingAddress: '10 Jalan Sultan Ismail, KL',
    beneficialOwners: [
      {
        name: 'Tan Wei Ming',
        nationality: 'MY',
        residencyCountry: 'MY',
        ownershipPercent: 100,
      },
    ],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: `enc/kyb/${opts.suffix}.pdf`,
        retainUntilIso: '2031-11-27T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: `test-kyb-${opts.suffix}`,
  })

  await runtime.tenancy.reviewKybCaseByStaff({
    staffId: `staff-rev-${opts.suffix}`,
    staffRole: 'REVIEWER',
    tenantId: ownerCtx.tenantId,
    caseId: kybCase.id,
    decision: opts.decision,
    reason: `Approved ${opts.decision} for scheduler test`,
  })

  return runtime.tenancy.switchTenantContext({
    userId: ownerCtx.userId,
    targetTenantId: ownerCtx.tenantId,
    requestId: `test-ctx-${opts.suffix}`,
  })
}

async function seedPublishedSite(runtime: PlatformBackendRuntime, tenantId: string, subdomainLabel: string, releaseId: string, trustLevel: 'T0' | 'T1' | 'T2') {
  const subdomain = runtime.siteEngine.allocatePlatformSubdomain(tenantId, subdomainLabel)
  await runtime.siteEngine.publishStaticRelease({
    tenantId,
    releaseId,
    trustLevel,
    files: {
      'index.html': {
        content: `<html><body><h1>${subdomainLabel}</h1></body></html>`,
        contentType: 'text/html',
      },
    },
  })
  return subdomain
}

describe('@platform/scheduler 八大定时巡检、租约互斥与故障死信隔离套件', () => {
  describe('1. 分布式租约互斥锁与过期自动释放', () => {
    it('tryAcquireJobLease 互斥生效：worker-1 持有期间阻断 worker-2，释放后 worker-2 可获取；不同任务租约相互独立', () => {
      const { scheduler } = createSchedulerHarness({ leaseTtlMs: 60_000 })

      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-1')).toBe(true)
      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-2')).toBe(false)
      // 不同任务键互不阻塞
      expect(scheduler.tryAcquireJobLease('DANGLING_DOMAIN_SWEEP', 'worker-2')).toBe(true)

      scheduler.releaseJobLease('CERT_EXPIRY_SWEEP', 'worker-1')
      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-2')).toBe(true)
    })

    it('租约未过期时 worker-2 调用 runJob 返回 SKIPPED_LOCKED；worker-1 释放后 worker-2 可成功执行', async () => {
      const { scheduler } = createSchedulerHarness({ leaseTtlMs: 60_000 })

      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-1')).toBe(true)

      const skipped = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-2' })
      expect(skipped.jobKey).toBe('CERT_EXPIRY_SWEEP')
      expect(skipped.status).toBe('SKIPPED_LOCKED')

      scheduler.releaseJobLease('CERT_EXPIRY_SWEEP', 'worker-1')

      const succeeded = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-2' })
      expect(succeeded.jobKey).toBe('CERT_EXPIRY_SWEEP')
      expect(succeeded.status).toBe('SUCCEEDED')
    })

    it('推进时钟超过 leaseTtlMs 后租约自动过期释放，worker-2 无需显式解锁即可抢占并执行', async () => {
      const { scheduler, advanceMs } = createSchedulerHarness({ leaseTtlMs: 30_000 })

      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-1')).toBe(true)

      advanceMs(29_000)
      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-2')).toBe(false)
      const stillLocked = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-2' })
      expect(stillLocked.status).toBe('SKIPPED_LOCKED')

      advanceMs(2_000)
      const afterExpiry = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-2' })
      expect(afterExpiry.status).toBe('SUCCEEDED')
    })

    it('非持有者调用 releaseJobLease 无法提前窃取或释放他人未过期的租约', async () => {
      const { scheduler } = createSchedulerHarness({ leaseTtlMs: 60_000 })

      expect(scheduler.tryAcquireJobLease('PAYMENT_HOURLY_RECONCILE', 'worker-1')).toBe(true)
      scheduler.releaseJobLease('PAYMENT_HOURLY_RECONCILE', 'worker-2')

      expect(scheduler.tryAcquireJobLease('PAYMENT_HOURLY_RECONCILE', 'worker-2')).toBe(false)
      const outcome = await scheduler.runJob('PAYMENT_HOURLY_RECONCILE', { holderId: 'worker-2' })
      expect(outcome.status).toBe('SKIPPED_LOCKED')
    })
  })

  describe('2. 八大定时任务真实业务联动验证', () => {
    it('CERT_EXPIRY_SWEEP：今天到期的证书事实自动置为 EXPIRED，未到期证书保持 CONFIRMED，summary 记录到期数量', async () => {
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()
      const { tenant, owner } = await registerTenant(runtime, knownTenantIds, {
        email: 'cert-owner@example.com',
        userId: 'u-cert-owner',
        tenantName: 'Apex Lighting Sdn Bhd',
        tenantSlug: 'apex-lighting',
      })
      const humanActor: Actor = { type: 'USER', id: owner.userId }

      const expiredToday = await runtime.catalogFacts.registerCertificate({
        tenantId: tenant.id,
        actor: humanActor,
        certNumber: 'CE-2026-EXP',
        standard: 'CE-LVD',
        issuer: 'TUV',
        applicableModels: ['AL-100'],
        holderName: 'Apex Lighting Sdn Bhd',
        tenantLegalName: 'Apex Lighting Sdn Bhd',
        hasAuthorizationDoc: false,
        validUntilDate: TODAY,
        evidenceFileId: 'ev-cert-exp',
      })

      const validFuture = await runtime.catalogFacts.registerCertificate({
        tenantId: tenant.id,
        actor: humanActor,
        certNumber: 'CE-2027-OK',
        standard: 'CE-EMC',
        issuer: 'TUV',
        applicableModels: ['AL-200'],
        holderName: 'Apex Lighting Sdn Bhd',
        tenantLegalName: 'Apex Lighting Sdn Bhd',
        hasAuthorizationDoc: false,
        validUntilDate: '2027-06-30',
        evidenceFileId: 'ev-cert-ok',
      })

      const outcome = await scheduler.runJob('CERT_EXPIRY_SWEEP')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(Object.values(outcome.summary)).toContain(1)

      const factMap = await runtime.catalogFacts.readerForTenant(tenant.id).getMany([expiredToday.fact.id, validFuture.fact.id])
      expect(factMap.get(expiredToday.fact.id)?.status).toBe('EXPIRED')
      expect(factMap.get(validFuture.fact.id)?.status).toBe('CONFIRMED')
    })

    it('CERT_EXPIRY_SWEEP：联动页面/社媒引用追踪，到期撤下并从 confirmedFor 移除', async () => {
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()
      const { tenant, owner } = await registerTenant(runtime, knownTenantIds, {
        email: 'cert-usage@example.com',
        userId: 'u-cert-usage',
        tenantName: 'Solaris Tech',
        tenantSlug: 'solaris-tech',
      })
      const humanActor: Actor = { type: 'USER', id: owner.userId }

      const certExp1 = await runtime.catalogFacts.registerCertificate({
        tenantId: tenant.id,
        actor: humanActor,
        certNumber: 'UL-EXP-1',
        standard: 'UL',
        issuer: 'UL',
        applicableModels: ['SL-1'],
        holderName: 'Solaris Tech',
        tenantLegalName: 'Solaris Tech',
        hasAuthorizationDoc: false,
        validUntilDate: TODAY,
        evidenceFileId: 'ev-ul-1',
      })
      const certExp2 = await runtime.catalogFacts.registerCertificate({
        tenantId: tenant.id,
        actor: humanActor,
        certNumber: 'FCC-EXP-2',
        standard: 'FCC',
        issuer: 'FCC',
        applicableModels: ['SL-2'],
        holderName: 'Solaris Tech',
        tenantLegalName: 'Solaris Tech',
        hasAuthorizationDoc: false,
        validUntilDate: '2026-11-26',
        evidenceFileId: 'ev-fcc-2',
      })

      const usage = runtime.catalogFacts.usageRecorderForTenant(tenant.id)
      await usage.replaceUsages({ type: 'PAGE_VERSION', id: 'page-certs-main' }, [{ factId: certExp1.fact.id, pointer: '/trustBadges/0' }])
      await usage.replaceUsages({ type: 'SOCIAL_POST', id: 'post-cert-promo' }, [{ factId: certExp2.fact.id, pointer: '/claims/0' }])

      const outcome = await scheduler.runJob('CERT_EXPIRY_SWEEP')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(Object.values(outcome.summary)).toContain(2)

      const confirmed = await runtime.catalogFacts.readerForTenant(tenant.id).confirmedFor(certExp1.fact.subjectType, certExp1.fact.subjectId)
      expect(confirmed.find((f) => f.id === certExp1.fact.id)).toBeUndefined()
      expect(confirmed.find((f) => f.id === certExp2.fact.id)).toBeUndefined()
    })

    it('DANGLING_DOMAIN_SWEEP：自动解绑孤儿域名与非活跃租户域名并保留活跃租户域名路由', async () => {
      const externalHostnames = ['www.active-brand.test', 'www.orphan-shop.test', 'dangling-cname.partner.test']
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness({
        externalPointedHostnames: () => externalHostnames,
      })

      // 活跃租户（留在 knownTenantIds 中）
      const activeReg = await registerTenant(runtime, knownTenantIds, {
        email: 'active-dom@example.com',
        userId: 'u-active-dom',
        tenantName: 'Active Brand Co',
        tenantSlug: 'active-brand-co',
      })
      const activeCtx = await upgradeTenantTrust(runtime, activeReg.ownerCtx, {
        legalName: 'Active Brand Co',
        regNumber: 'REG-ACT-01',
        decision: 'APPROVE_T1',
        suffix: 'dom-active',
      })
      const activeSub = await seedPublishedSite(runtime, activeCtx.tenantId, 'active-brand', 'rel-active-1', 'T1')
      const activeCustom = await runtime.siteEngine.requestCustomDomain({
        tenantId: activeCtx.tenantId,
        trustLevel: 'T1',
        hostname: 'www.active-brand.test',
      })
      await runtime.siteEngine.verifyDomainTxtAndActivate({
        tenantId: activeCtx.tenantId,
        hostname: 'www.active-brand.test',
        observedTxtValues: [activeCustom.txtRecordValue],
        makePrimary: true,
      })

      // 孤儿/失活租户（故意不放入活跃列表 knownTenantIds）
      const orphanReg = await registerTenant(runtime, null, {
        email: 'orphan-dom@example.com',
        userId: 'u-orphan-dom',
        tenantName: 'Orphan Shop Co',
        tenantSlug: 'orphan-shop-co',
      })
      const orphanCtx = await upgradeTenantTrust(runtime, orphanReg.ownerCtx, {
        legalName: 'Orphan Shop Co',
        regNumber: 'REG-ORP-02',
        decision: 'APPROVE_T1',
        suffix: 'dom-orphan',
      })
      const orphanSub = await seedPublishedSite(runtime, orphanCtx.tenantId, 'orphan-brand', 'rel-orphan-1', 'T1')
      const orphanCustom = await runtime.siteEngine.requestCustomDomain({
        tenantId: orphanCtx.tenantId,
        trustLevel: 'T1',
        hostname: 'www.orphan-shop.test',
      })
      await runtime.siteEngine.verifyDomainTxtAndActivate({
        tenantId: orphanCtx.tenantId,
        hostname: 'www.orphan-shop.test',
        observedTxtValues: [orphanCustom.txtRecordValue],
        makePrimary: true,
      })

      expect(await runtime.adapters.edgeKv.resolveHost('www.orphan-shop.test')).not.toBeNull()
      expect(await runtime.adapters.edgeKv.resolveHost(orphanSub)).not.toBeNull()

      const outcome = await scheduler.runJob('DANGLING_DOMAIN_SWEEP')
      expect(outcome.status).toBe('SUCCEEDED')

      // 孤儿自定义域名与子域名已从 edgeKv 解绑，活跃租户保持完好
      expect(await runtime.adapters.edgeKv.resolveHost('www.orphan-shop.test')).toBeNull()
      expect(await runtime.adapters.edgeKv.resolveHost(orphanSub)).toBeNull()
      expect((await runtime.adapters.edgeKv.resolveHost('www.active-brand.test'))?.tenantId).toBe(activeCtx.tenantId)
      expect((await runtime.adapters.edgeKv.resolveHost(activeSub))?.tenantId).toBe(activeCtx.tenantId)

      const summaryNumeric = Object.values(outcome.summary).filter((v): v is number => typeof v === 'number')
      expect(summaryNumeric.some((n) => n >= 3)).toBe(true)
    })

    it('PAYOUT_COOLDOWN_ACTIVATION：跨过 24 小时冷静期后自动激活 PENDING_COOLDOWN 收款账户为 ACTIVE_LOCKED', async () => {
      const { runtime, scheduler, knownTenantIds, advanceHours, nowMs } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'payout-owner@example.com',
        userId: 'u-payout-owner',
        tenantName: 'Payout Trade Sdn Bhd',
        tenantSlug: 'payout-trade',
      })
      const t2Ctx = await upgradeTenantTrust(runtime, reg.ownerCtx, {
        legalName: 'Payout Trade Sdn Bhd',
        regNumber: 'REG-PAY-01',
        decision: 'APPROVE_T2',
        suffix: 'payout',
      })

      // 首个收款账户立即 ACTIVE_LOCKED，第二个进入 24h PENDING_COOLDOWN
      await runtime.tradePayments.proposePayoutAccount(t2Ctx, {
        channel: 'BANK_BENEFICIARY',
        beneficiaryName: 'Payout Trade Sdn Bhd',
        maskedAccountDisplay: 'MAYBANK ****1001',
        stepUpVerified: true,
        ownerConsented: true,
      })
      const pendingReplacement = await runtime.tradePayments.proposePayoutAccount(t2Ctx, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Payout Trade Treasury',
        maskedAccountDisplay: 'AWX ****8899',
        stepUpVerified: true,
        ownerConsented: true,
      })
      expect(pendingReplacement.status).toBe('PENDING_COOLDOWN')

      // 未满 24h 运行任务：不得提前激活
      advanceHours(12)
      const prematureOutcome = await scheduler.runJob('PAYOUT_COOLDOWN_ACTIVATION')
      expect(prematureOutcome.status).toBe('SUCCEEDED')
      await expect(
        runtime.tradePayments.createQuoteDraft(t2Ctx, {
          inquiryId: 'inq-premature',
          currency: 'USD',
          incoterm: 'FOB',
          lines: [{ sku: 'SKU-1', description: 'Lamp', quantity: 1, unitPriceMinor: 5_000 }],
          payoutAccountId: pendingReplacement.id,
          validUntilIso: new Date(nowMs() + 3 * HOURS_24_MS).toISOString(),
        }),
      ).rejects.toThrow()

      // 跨过 24h 后运行任务：自动激活为 ACTIVE_LOCKED 并可用于报价开票
      advanceHours(13)
      const maturedOutcome = await scheduler.runJob('PAYOUT_COOLDOWN_ACTIVATION')
      expect(maturedOutcome.status).toBe('SUCCEEDED')
      expect(Object.values(maturedOutcome.summary)).toContain(1)

      const quote = await runtime.tradePayments.createQuoteDraft(t2Ctx, {
        inquiryId: 'inq-matured',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'SKU-1', description: 'Lamp', quantity: 2, unitPriceMinor: 5_000 }],
        payoutAccountId: pendingReplacement.id,
        validUntilIso: new Date(nowMs() + 3 * HOURS_24_MS).toISOString(),
      })
      expect(quote.payoutAccountId).toBe(pendingReplacement.id)
    })

    it('PAYMENT_HOURLY_RECONCILE：主动拉取 PSP 侧已 SUCCEEDED 但业务侧漏回调的收款单并补单（repairedCount === 1）', async () => {
      const { runtime, scheduler, knownTenantIds, nowMs } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'recon-owner@example.com',
        userId: 'u-recon-owner',
        tenantName: 'Recon Export Sdn Bhd',
        tenantSlug: 'recon-export',
      })
      const t2Ctx = await upgradeTenantTrust(runtime, reg.ownerCtx, {
        legalName: 'Recon Export Sdn Bhd',
        regNumber: 'REG-REC-01',
        decision: 'APPROVE_T2',
        suffix: 'recon',
      })

      const payout = await runtime.tradePayments.proposePayoutAccount(t2Ctx, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Recon Export Sdn Bhd',
        maskedAccountDisplay: 'AWX ****4455',
        stepUpVerified: true,
        ownerConsented: true,
      })
      const draft = await runtime.tradePayments.createQuoteDraft(t2Ctx, {
        inquiryId: 'inq-recon-1',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'SKU-REC-1', description: 'Motor', quantity: 5, unitPriceMinor: 12_000 }],
        payoutAccountId: payout.id,
        validUntilIso: new Date(nowMs() + 5 * HOURS_24_MS).toISOString(),
      })
      const sentQuote = await runtime.tradePayments.approveAndSendQuote(t2Ctx, draft.id)

      const payReq = await runtime.tradePayments.createMilestonePaymentLink(t2Ctx, {
        quoteId: sentQuote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 30_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'test-sched-recon-pay-1',
      })

      // 仅在 PSP 适配器侧完成支付，模拟业务侧 Webhook 漏回调
      const sessionId = runtime.adapters.payment.getSession(t2Ctx.tenantId, payReq.id)
        ? payReq.id
        : decodeURIComponent(payReq.checkoutUrl.split('/').pop() ?? '')
      const rawWebhook = JSON.stringify({
        eventId: 'evt-sched-psp-only-1',
        tenantId: t2Ctx.tenantId,
        requestId: sessionId,
        status: 'SUCCEEDED',
        // FIX-FRZ-06-AMT（所有者 2026-12-03 裁定）：SUCCEEDED 回调必须带与收款单一致的金额与币种
        amountMinor: 30_000,
        currency: 'USD',
      })
      const signature = runtime.adapters.payment.signWebhookPayload(rawWebhook)
      const pspOnly = await runtime.adapters.payment.handleWebhook({ rawBody: rawWebhook, signature })
      expect(pspOnly.accepted).toBe(true)

      expect(runtime.tradePayments.listSettlementRows(t2Ctx.tenantId)).toHaveLength(0)

      const outcome = await scheduler.runJob('PAYMENT_HOURLY_RECONCILE')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(outcome.summary.repairedCount).toBe(1)

      const rows = runtime.tradePayments.listSettlementRows(t2Ctx.tenantId)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.paymentRequestId).toBe(payReq.id)
      expect(rows[0]?.grossMinor).toBe(30_000)

      // 幂等重跑不再重复补单
      const secondOutcome = await scheduler.runJob('PAYMENT_HOURLY_RECONCILE')
      expect(secondOutcome.status).toBe('SUCCEEDED')
      expect(secondOutcome.summary.repairedCount).toBe(0)
    })

    it('SYNTHETIC_STOREFRONT_PROBE：对活跃租户执行合成探针并写入 growthOps 评估 SLO', async () => {
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'probe-owner@example.com',
        userId: 'u-probe-owner',
        tenantName: 'Probe Lighting Co',
        tenantSlug: 'probe-lighting',
      })
      await seedPublishedSite(runtime, reg.tenant.id, 'probe-lighting', 'rel-probe-1', 'T0')

      const outcome = await scheduler.runJob('SYNTHETIC_STOREFRONT_PROBE')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(Object.values(outcome.summary)).toContain(1)

      const slo = runtime.growthOps.evaluateTenantSlo(reg.tenant.id)
      expect(slo.healthy).toBe(true)
      expect(slo.errorRateBps).toBe(0)
      expect(slo.p95LatencyMs).toBeGreaterThanOrEqual(0)
    })

    it('INQUIRY_SLA_AND_RETENTION：巡检发现超时未回复询盘并精确统计超时数量', async () => {
      const { runtime, scheduler, knownTenantIds, advanceMinutes } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'sla-owner@example.com',
        userId: 'u-sla-owner',
        tenantName: 'SLA Machinery',
        tenantSlug: 'sla-machinery',
      })

      const overdueSub = await runtime.crmInquiries.submitInquiry({
        tenantId: reg.tenant.id,
        idempotencyKey: 'test-sla-overdue-1',
        entryKind: 'CONTACT_FORM',
        buyerName: 'Hans Weber',
        buyerEmail: 'hans@buyer-de.example.com',
        message: 'Need quote for 50 CNC units.',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.11',
        resolvedCountryCode: 'DE',
      })
      const repliedSub = await runtime.crmInquiries.submitInquiry({
        tenantId: reg.tenant.id,
        idempotencyKey: 'test-sla-replied-2',
        entryKind: 'CONTACT_FORM',
        buyerName: 'Maria Silva',
        buyerEmail: 'maria@buyer-es.example.com',
        message: 'Looking for OEM specification sheet.',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.12',
        resolvedCountryCode: 'ES',
      })

      advanceMinutes(20)
      await runtime.crmInquiries.transitionInquiryStatus(reg.ownerCtx, repliedSub.inquiry.id, 'IN_PROGRESS')

      // 推进超过默认 120 分钟 SLA
      advanceMinutes(120)
      const outcome = await scheduler.runJob('INQUIRY_SLA_AND_RETENTION')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(Object.values(outcome.summary)).toContain(1)

      const overdue = runtime.crmInquiries.findOverdueUnrespondedInquiries(reg.tenant.id)
      expect(overdue.map((item) => item.id)).toEqual([overdueSub.inquiry.id])
    })

    it('INQUIRY_SLA_AND_RETENTION：按 D2-11 留存策略自动清理满 30 天垃圾询盘与满 12 个月历史询盘', async () => {
      const { runtime, scheduler, knownTenantIds, advanceDays } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'ret-owner@example.com',
        userId: 'u-ret-owner',
        tenantName: 'Retention Co',
        tenantSlug: 'retention-co',
      })

      await runtime.crmInquiries.submitInquiry({
        tenantId: reg.tenant.id,
        idempotencyKey: 'test-ret-normal-1',
        entryKind: 'QUOTE_FORM',
        buyerName: 'Lukas Meyer',
        buyerEmail: 'lukas@buyer-corp.de',
        message: 'Requesting CIF Hamburg price list.',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.21',
        resolvedCountryCode: 'DE',
      })
      await runtime.crmInquiries.submitInquiry({
        tenantId: reg.tenant.id,
        idempotencyKey: 'test-ret-spam-1',
        entryKind: 'CONTACT_FORM',
        buyerName: 'Spam Bot',
        buyerEmail: 'junk@mailinator.com',
        message: 'Cheap seo backlinks buy now!',
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.22',
        resolvedCountryCode: 'US',
      })

      expect(runtime.crmInquiries.listMerchantInquiries(reg.ownerCtx, { includeSpam: true })).toHaveLength(2)

      // 满 31 天：仅清理垃圾询盘，保留正常询盘
      advanceDays(31)
      const after31Outcome = await scheduler.runJob('INQUIRY_SLA_AND_RETENTION')
      expect(after31Outcome.status).toBe('SUCCEEDED')
      expect(Object.values(after31Outcome.summary)).toContain(1)
      expect(runtime.crmInquiries.listMerchantInquiries(reg.ownerCtx, { includeSpam: true })).toHaveLength(1)

      // 满 371 天（超过 12 个月）：清理超期正常询盘
      advanceDays(340)
      const afterYearOutcome = await scheduler.runJob('INQUIRY_SLA_AND_RETENTION')
      expect(afterYearOutcome.status).toBe('SUCCEEDED')
      expect(Object.values(afterYearOutcome.summary)).toContain(1)
      expect(runtime.crmInquiries.listMerchantInquiries(reg.ownerCtx, { includeSpam: true })).toHaveLength(0)
    })

    it('ONBOARDING_CHURN_REMINDER：按停滞时长在 25h 触发第 1 次、73h 触发第 2 次、200h 不再触发第 3 次（且尊重退订）', async () => {
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()

      const t1 = await registerTenant(runtime, knownTenantIds, {
        email: 'churn-1@example.com',
        userId: 'u-churn-1',
        tenantName: 'Churn One',
        tenantSlug: 'churn-one',
      })
      runtime.orchestration.startOrResumeOnboarding(t1.ownerCtx, 'lighting')

      const t2 = await registerTenant(runtime, knownTenantIds, {
        email: 'churn-2@example.com',
        userId: 'u-churn-2',
        tenantName: 'Churn Two',
        tenantSlug: 'churn-two',
      })
      runtime.orchestration.startOrResumeOnboarding(t2.ownerCtx, 'lighting')
      runtime.orchestration.optOutOnboardingReminders(t2.tenant.id)

      // 25h：仅 t1 触发第 1 次提醒，t2 已退订不触发
      const r25 = await scheduler.runJob('ONBOARDING_CHURN_REMINDER', {
        hoursInactiveForOnboarding: 25,
      })
      expect(r25.status).toBe('SUCCEEDED')
      expect(Object.values(r25.summary)).toContain(1)

      // 73h：t1 触发第 2 次提醒
      const r73 = await scheduler.runJob('ONBOARDING_CHURN_REMINDER', {
        hoursInactiveForOnboarding: 73,
      })
      expect(r73.status).toBe('SUCCEEDED')
      expect(Object.values(r73.summary)).toContain(1)

      // 200h：最多发送 2 次，不再触发第 3 次
      const r200 = await scheduler.runJob('ONBOARDING_CHURN_REMINDER', {
        hoursInactiveForOnboarding: 200,
      })
      expect(r200.status).toBe('SUCCEEDED')
      const numericAt200 = Object.values(r200.summary).filter((v): v is number => typeof v === 'number')
      expect(numericAt200).not.toContain(1)
      expect(numericAt200).toContain(0)
    })

    it('DAILY_LEDGER_AND_AUDIT_DIGEST：执行每日钱包对账、I3 审计哈希链完整性校验与日终摘要导出（chainIntact === true）', async () => {
      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()
      const reg = await registerTenant(runtime, knownTenantIds, {
        email: 'digest-owner@example.com',
        userId: 'u-digest-owner',
        tenantName: 'Digest Corp',
        tenantSlug: 'digest-corp',
      })
      await runtime.wallet.topup({
        tenantId: reg.tenant.id,
        amount: fromMajor('40.00', 'USD'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'test-digest-topup-1',
      })

      const outcome = await scheduler.runJob('DAILY_LEDGER_AND_AUDIT_DIGEST')
      expect(outcome.status).toBe('SUCCEEDED')
      expect(outcome.summary.chainIntact).toBe(true)
      expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
      expect(runtime.wallet.reconcileDaily().ok).toBe(true)

      const dailyDigest = runtime.growthOps.auditLedger.exportDailyDigest(TODAY)
      expect(dailyDigest.count).toBeGreaterThan(0)
      expect(dailyDigest.tipHash.length).toBeGreaterThan(0)
    })
  })

  describe('3. 整轮巡检 runAllDueJobs、故障隔离与死信队列', () => {
    it('SCHEDULED_JOB_KEYS 覆盖全部八大定时任务，runAllDueJobs 默认全绿执行并保持 I3 审计链完整', async () => {
      const expectedKeys: readonly ScheduledJobKey[] = [
        'CERT_EXPIRY_SWEEP',
        'DANGLING_DOMAIN_SWEEP',
        'PAYOUT_COOLDOWN_ACTIVATION',
        'PAYMENT_HOURLY_RECONCILE',
        'SYNTHETIC_STOREFRONT_PROBE',
        'INQUIRY_SLA_AND_RETENTION',
        'ONBOARDING_CHURN_REMINDER',
        'DAILY_LEDGER_AND_AUDIT_DIGEST',
      ]
      expect(SCHEDULED_JOB_KEYS).toEqual(expectedKeys)

      const { runtime, scheduler, knownTenantIds } = createSchedulerHarness()
      await registerTenant(runtime, knownTenantIds, {
        email: 'all-jobs@example.com',
        userId: 'u-all-jobs',
        tenantName: 'All Jobs Co',
        tenantSlug: 'all-jobs-co',
      })

      const outcomes = await scheduler.runAllDueJobs()
      expect(outcomes).toHaveLength(8)
      expect(outcomes.map((o) => o.jobKey)).toEqual(expectedKeys)
      for (const item of outcomes) {
        expect(item.status).toBe('SUCCEEDED')
        expect(item.durationMs).toBeGreaterThanOrEqual(0)
      }
      expect(scheduler.listDeadLetters()).toEqual([])
      expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
    })

    it('核心稳定性红线：DANGLING_DOMAIN_SWEEP 抛错时自动隔离为 FAILED_ISOLATED 并入死信队列，其余 7 个任务全部 SUCCEEDED', async () => {
      const { scheduler, runtime, knownTenantIds } = createSchedulerHarness()
      await registerTenant(runtime, knownTenantIds, {
        email: 'isolate-owner@example.com',
        userId: 'u-isolate-owner',
        tenantName: 'Isolate Co',
        tenantSlug: 'isolate-co',
      })

      scheduler.registerCustomJobHook('DANGLING_DOMAIN_SWEEP', () => {
        throw new Error('simulated dns api timeout')
      })

      const outcomes = await scheduler.runAllDueJobs()
      expect(outcomes).toHaveLength(8)

      const failed = outcomes.find((o) => o.jobKey === 'DANGLING_DOMAIN_SWEEP')
      expect(failed?.status).toBe('FAILED_ISOLATED')
      expect(failed?.errorMessage).toContain('simulated dns api timeout')

      const otherSeven = outcomes.filter((o) => o.jobKey !== 'DANGLING_DOMAIN_SWEEP')
      expect(otherSeven).toHaveLength(7)
      for (const okJob of otherSeven) {
        expect(okJob.status).toBe('SUCCEEDED')
      }

      const deadLetters = scheduler.listDeadLetters()
      expect(deadLetters).toHaveLength(1)
      expect(deadLetters[0]?.jobKey).toBe('DANGLING_DOMAIN_SWEEP')
      expect(deadLetters[0]?.errorMessage).toContain('simulated dns api timeout')
      expect(Date.parse(deadLetters[0]?.occurredAtIso ?? '')).not.toBeNaN()
    })

    it('多任务并发注入异步/同步异常时均分别隔离进死信队列，其余 6 个任务照常完成', async () => {
      const { scheduler } = createSchedulerHarness()

      scheduler.registerCustomJobHook('SYNTHETIC_STOREFRONT_PROBE', async () => {
        await Promise.reject(new Error('probe endpoint unreachable'))
      })
      scheduler.registerCustomJobHook('PAYMENT_HOURLY_RECONCILE', () => {
        throw new Error('psp gateway 502 bad gateway')
      })

      const outcomes = await scheduler.runAllDueJobs()
      expect(outcomes).toHaveLength(8)

      const probeOutcome = outcomes.find((o) => o.jobKey === 'SYNTHETIC_STOREFRONT_PROBE')
      const reconOutcome = outcomes.find((o) => o.jobKey === 'PAYMENT_HOURLY_RECONCILE')
      expect(probeOutcome?.status).toBe('FAILED_ISOLATED')
      expect(probeOutcome?.errorMessage).toContain('probe endpoint unreachable')
      expect(reconOutcome?.status).toBe('FAILED_ISOLATED')
      expect(reconOutcome?.errorMessage).toContain('psp gateway 502 bad gateway')

      const healthySix = outcomes.filter((o) => o.jobKey !== 'SYNTHETIC_STOREFRONT_PROBE' && o.jobKey !== 'PAYMENT_HOURLY_RECONCILE')
      expect(healthySix).toHaveLength(6)
      for (const item of healthySix) {
        expect(item.status).toBe('SUCCEEDED')
      }

      const deadLetters = scheduler.listDeadLetters()
      expect(deadLetters).toHaveLength(2)
      expect(deadLetters.map((d) => d.jobKey)).toEqual(expect.arrayContaining(['SYNTHETIC_STOREFRONT_PROBE', 'PAYMENT_HOURLY_RECONCILE']))
    })

    it('单任务失败后必须自动释放租约锁避免死锁；且某任务被他人锁定时 runAllDueJobs 仅跳过该任务而执行其余 7 项', async () => {
      const { scheduler } = createSchedulerHarness({ leaseTtlMs: 60_000 })

      let shouldFail = true
      scheduler.registerCustomJobHook('CERT_EXPIRY_SWEEP', () => {
        if (shouldFail) {
          throw new Error('transient fact store error')
        }
      })

      const failedRun = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-a' })
      expect(failedRun.status).toBe('FAILED_ISOLATED')

      // 失败后租约必须释放，worker-b 可以立即重试并成功
      shouldFail = false
      const retryRun = await scheduler.runJob('CERT_EXPIRY_SWEEP', { holderId: 'worker-b' })
      expect(retryRun.status).toBe('SUCCEEDED')

      // 当 worker-other 持有 CERT_EXPIRY_SWEEP 租约时，runAllDueJobs 仅跳过该任务，其余 7 个任务照常执行
      expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', 'worker-other')).toBe(true)
      const batchOutcomes = await scheduler.runAllDueJobs({ holderId: 'worker-cron' })
      expect(batchOutcomes).toHaveLength(8)
      expect(batchOutcomes.find((o) => o.jobKey === 'CERT_EXPIRY_SWEEP')?.status).toBe('SKIPPED_LOCKED')
      const remaining = batchOutcomes.filter((o) => o.jobKey !== 'CERT_EXPIRY_SWEEP')
      expect(remaining).toHaveLength(7)
      for (const item of remaining) {
        expect(item.status).toBe('SUCCEEDED')
      }
    })
  })
})
