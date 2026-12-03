// FIX-FRZ-06-AMT 第二轮独立验收测试（J2-03，由非实现方编写）：经 storefront-worker 回调入口锁住安全审查发现 C-1。
//
// 场景：PSP 发来金额币种正确、但手续费 pspFeeMinor 超过收款单金额的 SUCCEEDED 回调。服务层必须在任何写入前拒收。
// 回调入口对首个这种回调不得返回 200 + accepted:true（可以是 422 validation_failed，也可以是 200 accepted:false）。
// PSP 以同一报文重试时：要么继续拒收，要么真正入账并带结算流水；绝不能出现“200 成功 / 状态 SUCCEEDED 却没有结算流水”。
// 核心不变式：收款单状态为 SUCCEEDED 时，必有且只有 1 笔结算流水；不为 SUCCEEDED 时没有流水。
// 之后换新 eventId 带合法手续费的回调必须正常入账（流水手续费取合法值），重放多次只记 1 笔。

import { AppError, fromMajor } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const WEBHOOK_API_DOMAIN = 'api.platform.test'
const ADMIN_CONTROL_DOMAIN = 'admin.example.test'
const DAY_MS = 24 * 60 * 60 * 1000

function createWorkerHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  const currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now: () => new Date(currentMs) })
  const worker = createStorefrontWorker({
    runtime,
    webhookApiDomain: WEBHOOK_API_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    nowMs: () => currentMs,
  })
  return { runtime, worker, nowMs: () => currentMs }
}

type Harness = ReturnType<typeof createWorkerHarness>

/** 注册租户并升到 T2（可发起在线收款） */
async function setupT2Tenant(harness: Harness, slug: string) {
  const { runtime } = harness
  const userId = `u-${slug}`
  const otp = await runtime.tenancy.requestLoginOtp({ email: `owner@${slug}.test`, ip: '203.0.113.10' })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: `${slug} Co`,
    tenantSlug: slug,
    idempotencyKey: `test-reg-${slug}`,
    ip: '203.0.113.10',
  })
  let ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-${slug}` })
  await runtime.wallet.topup({
    tenantId: reg.tenant.id,
    amount: fromMajor('50.00', 'USD'),
    channel: 'AIRWALLEX',
    idempotencyKey: `test-topup-${slug}`,
  })
  runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
  const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: `202601-${slug}`,
    legalName: `${slug} Sdn Bhd`,
    legalRepresentative: 'Tan Mei Ling',
    registeredAddress: '10 Jalan Sultan, Kuala Lumpur',
    operatingAddress: '10 Jalan Sultan, Kuala Lumpur',
    beneficialOwners: [{ name: 'Tan Mei Ling', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: `enc/kyb/${slug}.pdf`,
        retainUntilIso: '2031-11-28T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: `test-kyb-${slug}`,
  })
  await runtime.tenancy.reviewKybCaseByStaff({
    staffId: 'test-staff-reviewer',
    staffRole: 'REVIEWER',
    tenantId: reg.tenant.id,
    caseId: kybCase.id,
    decision: 'APPROVE_T2',
    reason: 'Verified for online payment acceptance test',
  })
  ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-t2-${slug}` })
  return { tenant: reg.tenant, ownerCtx }
}

/** 报价总额 100000（10 × 10000 USD 分），开一笔 30000 定金收款链接，可选再开一笔 70000 尾款 */
async function createDepositLink(harness: Harness, ownerCtx: Awaited<ReturnType<typeof setupT2Tenant>>['ownerCtx'], slug: string, withBalance = false) {
  const tp = harness.runtime.tradePayments
  const payout = await tp.proposePayoutAccount(ownerCtx, {
    channel: 'AIRWALLEX_DIRECT',
    beneficiaryName: `${slug} Sdn Bhd`,
    maskedAccountDisplay: 'AWX ****7788',
    stepUpVerified: true,
    ownerConsented: true,
  })
  const draft = await tp.createQuoteDraft(ownerCtx, {
    inquiryId: `inq-${slug}`,
    currency: 'USD',
    incoterm: 'FOB',
    lines: [{ sku: 'LED-HB-150', description: 'Industrial Highbay 150W', quantity: 10, unitPriceMinor: 10_000 }],
    payoutAccountId: payout.id,
    validUntilIso: new Date(harness.nowMs() + 7 * DAY_MS).toISOString(),
  })
  const sent = await tp.approveAndSendQuote(ownerCtx, draft.id)
  const deposit = await tp.createMilestonePaymentLink(ownerCtx, {
    quoteId: sent.id,
    milestoneKind: 'DEPOSIT',
    amountMinor: 30_000,
    channel: 'AIRWALLEX_DIRECT',
    expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
    idempotencyKey: `test-pay-deposit-${slug}`,
  })
  const balance = withBalance
    ? await tp.createMilestonePaymentLink(ownerCtx, {
        quoteId: sent.id,
        milestoneKind: 'BALANCE',
        amountMinor: 70_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
        idempotencyKey: `test-pay-balance-${slug}`,
      })
    : null
  return { deposit, balance }
}

/** 适配器里的支付单号（与 orchestration 测试的取法一致） */
function adapterSessionIdOf(runtime: PlatformBackendRuntime, tenantId: string, req: { id: string; checkoutUrl: string }): string {
  return runtime.adapters.payment.getSession(tenantId, req.id) ? req.id : decodeURIComponent(req.checkoutUrl.split('/').pop() ?? '')
}

/** 用平台自己的签名键给回调签名（签名合法），经 worker 回调入口投递 */
async function postSignedWebhook(harness: Harness, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  const sig = harness.runtime.adapters.payment.signWebhookPayload(rawBody)
  const res = await harness.worker.fetch(
    new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': sig },
      body: rawBody,
    }),
  )
  const body = (await res.json()) as { ok?: boolean; accepted?: boolean; deduplicated?: boolean; currentStatus?: string; code?: string }
  return { status: res.status, body }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCode: string): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(expectedCode)
}

/** 30000 USD 定金单 + 已签名回调的公共准备 */
async function setupDeposit(slug: string) {
  const harness = createWorkerHarness()
  const { tenant, ownerCtx } = await setupT2Tenant(harness, slug)
  const { deposit } = await createDepositLink(harness, ownerCtx, slug)
  const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)
  return { harness, tenant, ownerCtx, deposit, sid }
}

/** 状态探针：经运行时门面报 PROCESSING（门面不为 PROCESSING 推进适配器），返回服务层当前状态 */
async function probeStatus(harness: Harness, tenantId: string, depositId: string): Promise<string> {
  const res = await harness.runtime.tradePayments.ingestPaymentEvent({
    eventId: `probe-${Math.random().toString(36).slice(2)}`,
    tenantId,
    paymentRequestId: depositId,
    reportedStatus: 'PROCESSING',
  })
  return res.currentStatus
}

/** 不变式：SUCCEEDED ⇔ 恰好 1 笔结算流水 */
async function expectLedgerInvariant(harness: Harness, tenantId: string, depositId: string): Promise<string> {
  const status = await probeStatus(harness, tenantId, depositId)
  const rows = harness.runtime.tradePayments.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === depositId)
  if (status === 'SUCCEEDED') {
    expect(rows).toHaveLength(1)
  } else {
    expect(rows).toHaveLength(0)
  }
  return status
}

function overFeePayload(tenantId: string, sid: string, depositId: string, eventId: string, pspFeeMinor: number): Record<string, unknown> {
  return {
    eventId,
    tenantId,
    paymentRequestId: depositId,
    requestId: sid,
    status: 'SUCCEEDED',
    reportedStatus: 'SUCCEEDED',
    amountMinor: 30_000,
    currency: 'USD',
    pspFeeMinor,
  }
}

function isRejected(res: { status: number; body: { accepted?: boolean; code?: string } }): boolean {
  return (res.status === 200 && res.body.accepted === false) || (res.status === 422 && res.body.code === 'validation_failed')
}

describe('FIX-FRZ-06-AMT R2 / C-1 回调入口：手续费超过金额的 SUCCEEDED 回调', () => {
  for (const fee of [30_001, 99_999] as const) {
    it(`手续费 ${fee}：首次回调被拒（422 validation_failed 或 200 accepted:false），无流水、不处于 SUCCEEDED`, async () => {
      const { harness, tenant, ownerCtx, deposit, sid } = await setupDeposit(`r2-over-${fee}`)
      const res = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, `evt-r2-over-${fee}`, fee))
      expect(res.body.accepted).not.toBe(true)
      expect(isRejected(res)).toBe(true)
      expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
      expect(await expectLedgerInvariant(harness, tenant.id, deposit.id)).not.toBe('SUCCEEDED')
      await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
      await expectAppError(
        () =>
          harness.runtime.tradePayments.refundMilestonePayment(ownerCtx, {
            paymentRequestId: deposit.id,
            amountMinor: 100,
            stepUpVerified: true,
            idempotencyKey: `rf-r2-over-${fee}`,
          }),
        'invalid_state',
      )
    })
  }

  it('PSP 同一报文重试 5 次：每次要么继续拒收，要么真正入账；任何一次 200 accepted:true 都必须已有 1 笔流水；不变式始终成立', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('r2-retry')
    const payload = overFeePayload(tenant.id, sid, deposit.id, 'evt-r2-retry', 30_001)
    const first = await postSignedWebhook(harness, payload)
    expect(isRejected(first)).toBe(true)
    await expectLedgerInvariant(harness, tenant.id, deposit.id)

    for (let i = 0; i < 5; i += 1) {
      const res = await postSignedWebhook(harness, payload)
      const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id).filter((r) => r.paymentRequestId === deposit.id)
      if (res.status === 200 && res.body.accepted === true) {
        expect(res.body.currentStatus).toBe('SUCCEEDED')
        expect(rows).toHaveLength(1)
        // 真正入账时手续费必须在合法区间内，不能把超额手续费记进流水
        expect(rows[0]?.pspFeeMinor).toBeGreaterThanOrEqual(0)
        expect(rows[0]?.pspFeeMinor).toBeLessThanOrEqual(30_000)
      } else {
        expect(isRejected(res)).toBe(true)
        expect(rows).toHaveLength(0)
      }
      if (res.body.currentStatus === 'SUCCEEDED') {
        expect(rows).toHaveLength(1)
      }
      await expectLedgerInvariant(harness, tenant.id, deposit.id)
    }
  })

  it('被拒之后跑主动对账：不变式仍成立（若补单为 SUCCEEDED 必带 1 笔流水），对账重复 3 次不多记', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('r2-recon')
    const first = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, 'evt-r2-recon', 30_001))
    expect(isRejected(first)).toBe(true)
    for (let i = 0; i < 3; i += 1) {
      await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
      await expectLedgerInvariant(harness, tenant.id, deposit.id)
    }
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id).length).toBeLessThanOrEqual(1)
  })

  it('被拒之后换新 eventId 带合法手续费（600）重放 10 次、再跑对账 2 次：最终必须 SUCCEEDED 且恰好 1 笔流水（gross 30000 / USD）；若回调被受理则手续费记 600', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('r2-fix')
    const bad = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, 'evt-r2-fix-bad', 30_001))
    expect(isRejected(bad)).toBe(true)

    const good = overFeePayload(tenant.id, sid, deposit.id, 'evt-r2-fix-good', 600)
    let acceptedOnce = false
    for (let i = 0; i < 10; i += 1) {
      const res = await postSignedWebhook(harness, good)
      expect(res.status).toBe(200)
      const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id).filter((r) => r.paymentRequestId === deposit.id)
      if (res.body.accepted === true) {
        acceptedOnce = true
        expect(res.body.currentStatus).toBe('SUCCEEDED')
        expect(rows).toHaveLength(1)
        expect(rows[0]?.pspFeeMinor).toBe(600)
      }
      if (res.body.currentStatus === 'SUCCEEDED') {
        expect(rows).toHaveLength(1)
      }
    }
    // 回调没被受理时，由主动对账兜底入账；无论哪条路，最终都必须真正入账且只有 1 笔
    await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
    await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.paymentRequestId).toBe(deposit.id)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.currency).toBe('USD')
    expect(rows[0]?.netMinor).toBe(30_000 - (rows[0]?.pspFeeMinor ?? -1))
    if (acceptedOnce) {
      expect(rows[0]?.pspFeeMinor).toBe(600)
      expect(rows[0]?.netMinor).toBe(29_400)
    }
    expect(await expectLedgerInvariant(harness, tenant.id, deposit.id)).toBe('SUCCEEDED')
  })

  it('跨租户：B 租户 tenantId 搭 A 的单号发手续费超额（及合法）的 SUCCEEDED，都不得入账；A、B 均无流水，A 不处于 SUCCEEDED', async () => {
    const a = await setupDeposit('r2-cross-a')
    const { tenant: tenantB } = await setupT2Tenant(a.harness, 'r2-cross-b')
    for (const [eventId, fee] of [
      ['evt-r2-cross-over', 30_001],
      ['evt-r2-cross-ok', 600],
    ] as const) {
      let res: Awaited<ReturnType<typeof postSignedWebhook>> | null = null
      try {
        res = await postSignedWebhook(a.harness, overFeePayload(tenantB.id, a.sid, a.deposit.id, eventId, fee))
      } catch {
        res = null
      }
      if (res) expect(res.body.accepted).not.toBe(true)
    }
    expect(a.harness.runtime.tradePayments.listSettlementRows(a.tenant.id)).toHaveLength(0)
    expect(a.harness.runtime.tradePayments.listSettlementRows(tenantB.id)).toHaveLength(0)
    expect(await expectLedgerInvariant(a.harness, a.tenant.id, a.deposit.id)).not.toBe('SUCCEEDED')
  })
})
