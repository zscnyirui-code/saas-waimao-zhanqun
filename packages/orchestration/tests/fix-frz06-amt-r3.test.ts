// FIX-FRZ-06-AMT 第三轮独立验收测试（J2-03，由非实现方编写）：锁住复审发现 C2-R。
//
// 目标行为（运行时门面 runtime.tradePayments.ingestPaymentEvent 的包装层）：
// 1. 只有在服务层结果状态等于上报状态、且该状态属 {SUCCEEDED, FAILED} 时，才推进适配器会话；
//    服务层忽略的事件（例如 DISPUTED 之后的 FAILED、已 SUCCEEDED 之后的 FAILED）不得把会话推成 FAILED。
// 2. W2：PENDING→DISPUTED→（FAILED 被忽略）→SUCCEEDED（争议胜诉）后，会话 SUCCEEDED、恰 1 笔流水，原路退款成功。
// 3. W5：并发 SUCCEEDED 与 FAILED 之后，服务层与适配器会话终态一致（同为 SUCCEEDED 或同为 FAILED），流水与状态匹配。
// 4. 适配器拒收同步（accepted:false）不得造成静默不一致：调用结束后（无论是否抛错），
//    服务层与会话要么同处同一终态，要么服务层未终结且会话仍 PENDING。
// 5. 跨租户与重放：B 租户上报 A 的单得 not_found，A 会话不动；同一事件重放多次只生效一次。

import { AppError, fromMajor } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '../src/index.ts'

const DAY_MS = 24 * 60 * 60 * 1000

function createHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  const currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now: () => new Date(currentMs) })
  return { runtime, nowMs: () => currentMs }
}
type Harness = ReturnType<typeof createHarness>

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
  await runtime.wallet.topup({ tenantId: reg.tenant.id, amount: fromMajor('50.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: `test-topup-${slug}` })
  runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
  const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: `202601-${slug}`,
    legalName: `${slug} Sdn Bhd`,
    legalRepresentative: 'Tan Mei Ling',
    registeredAddress: '10 Jalan Sultan, Kuala Lumpur',
    operatingAddress: '10 Jalan Sultan, Kuala Lumpur',
    beneficialOwners: [{ name: 'Tan Mei Ling', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: `enc/kyb/${slug}.pdf`, retainUntilIso: '2031-11-28T00:00:00.000Z' }],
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

/** 30000 USD 定金单 */
async function setupDeposit(harness: Harness, slug: string) {
  const { tenant, ownerCtx } = await setupT2Tenant(harness, slug)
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
  const sid = harness.runtime.adapters.payment.getSession(tenant.id, deposit.id) ? deposit.id : decodeURIComponent(deposit.checkoutUrl.split('/').pop() ?? '')
  return { tenant, ownerCtx, deposit, sid }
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

type LooseIngest = (input: Record<string, unknown>) => Promise<{ deduplicated: boolean; currentStatus: string }>
function looseIngest(harness: Harness): LooseIngest {
  return harness.runtime.tradePayments.ingestPaymentEvent as unknown as LooseIngest
}

async function probeStatus(harness: Harness, tenantId: string, depositId: string): Promise<string> {
  return (
    await harness.runtime.tradePayments.ingestPaymentEvent({
      eventId: `probe-${Math.random().toString(36).slice(2)}`,
      tenantId,
      paymentRequestId: depositId,
      reportedStatus: 'PROCESSING',
    })
  ).currentStatus
}

function sessionStatus(harness: Harness, tenantId: string, sid: string): string | undefined {
  return harness.runtime.adapters.payment.getSession(tenantId, sid)?.status
}

function rowsOf(harness: Harness, tenantId: string, depositId: string) {
  return harness.runtime.tradePayments.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === depositId)
}

/** 最终一致：服务层与会话同处同一终态（SUCCEEDED/FAILED），或服务层未终结且会话仍 PENDING；流水与状态匹配 */
async function expectConsistent(harness: Harness, tenantId: string, depositId: string, sid: string): Promise<string> {
  const svc = await probeStatus(harness, tenantId, depositId)
  const sess = sessionStatus(harness, tenantId, sid)
  if (svc === 'SUCCEEDED' || svc === 'FAILED') {
    expect(sess).toBe(svc)
  } else {
    expect(sess).toBe('PENDING')
  }
  expect(rowsOf(harness, tenantId, depositId)).toHaveLength(svc === 'SUCCEEDED' ? 1 : 0)
  return svc
}

async function settle<T>(p: Promise<T>): Promise<T | AppError> {
  try {
    return await p
  } catch (err) {
    if (err instanceof AppError) return err
    throw err
  }
}

describe('FIX-FRZ-06-AMT R3 / C2-R 运行时门面：只按服务层结果推进适配器会话', () => {
  it('W2：PENDING→DISPUTED，再报 FAILED（重放 3 次）被服务层忽略，会话不得被推成 FAILED，仍 PENDING', async () => {
    const harness = createHarness()
    const { tenant, deposit, sid } = await setupDeposit(harness, 'r3-w2a')
    const ingest = looseIngest(harness)
    expect((await ingest({ eventId: 'w2a-d', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'DISPUTED' })).currentStatus).toBe('DISPUTED')
    expect(sessionStatus(harness, tenant.id, sid)).toBe('PENDING')
    for (let i = 0; i < 3; i += 1) {
      const r = await ingest({ eventId: 'w2a-f', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED' })
      expect(r.currentStatus).toBe('DISPUTED')
      expect(sessionStatus(harness, tenant.id, sid)).toBe('PENDING')
    }
    expect(await expectConsistent(harness, tenant.id, deposit.id, sid)).toBe('DISPUTED')
  })

  it('W2：DISPUTED→（FAILED 被忽略）→争议胜诉 SUCCEEDED（手续费 100，重放 3 次）：会话 SUCCEEDED、恰 1 笔流水 fee 100；原路退款 100 成功', async () => {
    const harness = createHarness()
    const { tenant, ownerCtx, deposit, sid } = await setupDeposit(harness, 'r3-w2b')
    const ingest = looseIngest(harness)
    await ingest({ eventId: 'w2b-d', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'DISPUTED' })
    // 中途一条手续费超额的 SUCCEEDED 被服务层拒收（第二轮已锁），会话不动
    await expectAppError(
      () =>
        ingest({
          eventId: 'w2b-s0',
          tenantId: tenant.id,
          paymentRequestId: deposit.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 30_000,
          currency: 'USD',
          pspFeeMinor: 30_001,
        }),
      'validation_failed',
    )
    await ingest({ eventId: 'w2b-f', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED' })
    for (let i = 0; i < 3; i += 1) {
      const r = await ingest({
        eventId: 'w2b-s',
        tenantId: tenant.id,
        paymentRequestId: deposit.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 30_000,
        currency: 'USD',
        pspFeeMinor: 100,
      })
      expect(r.currentStatus).toBe('SUCCEEDED')
      expect(r.deduplicated).toBe(i > 0)
    }
    expect(sessionStatus(harness, tenant.id, sid)).toBe('SUCCEEDED')
    expect(await expectConsistent(harness, tenant.id, deposit.id, sid)).toBe('SUCCEEDED')
    const rows = rowsOf(harness, tenant.id, deposit.id)
    expect(rows[0]?.pspFeeMinor).toBe(100)
    expect(rows[0]?.netMinor).toBe(29_900)
    expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)).repairedCount).toBe(0)

    await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
    const refund = await harness.runtime.tradePayments.refundMilestonePayment(ownerCtx, {
      paymentRequestId: deposit.id,
      amountMinor: 100,
      stepUpVerified: true,
      idempotencyKey: 'rf-r3-w2b',
    })
    expect(refund.id).toBe(deposit.id)
    // 同一幂等键重放退款只生效一次
    const again = await harness.runtime.tradePayments.refundMilestonePayment(ownerCtx, {
      paymentRequestId: deposit.id,
      amountMinor: 100,
      stepUpVerified: true,
      idempotencyKey: 'rf-r3-w2b',
    })
    expect(again).toEqual(refund)
  })

  it('W1：银行转账由财务核销为 SUCCEEDED 后，门面再收到 FAILED：服务层仍 SUCCEEDED，会话不得被推成 FAILED', async () => {
    const harness = createHarness()
    const { tenant, ownerCtx, deposit, sid } = await setupDeposit(harness, 'r3-w1')
    await harness.runtime.tradePayments.reconcileBankTransferByFinance(ownerCtx, {
      paymentRequestId: deposit.id,
      bankSlipRef: 'SLIP-R3-W1',
      financeNote: 'bank slip matched',
    })
    const r = await looseIngest(harness)({ eventId: 'w1-f', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED' })
    expect(r.currentStatus).toBe('SUCCEEDED')
    expect(sessionStatus(harness, tenant.id, sid)).not.toBe('FAILED')
    expect(rowsOf(harness, tenant.id, deposit.id)).toHaveLength(1)
  })

  for (const order of ['SUCCEEDED-first', 'FAILED-first'] as const) {
    for (let round = 0; round < 3; round += 1) {
      it(`W5（${order} 第 ${round + 1} 轮）：并发 SUCCEEDED 与 FAILED 后服务层与会话终态一致，流水与状态匹配；再重放两条事件不改变终态`, async () => {
        const harness = createHarness()
        const slug = `r3-w5-${order === 'SUCCEEDED-first' ? 's' : 'f'}${round}`
        const { tenant, deposit, sid } = await setupDeposit(harness, slug)
        const ingest = looseIngest(harness)
        const s = () =>
          ingest({
            eventId: `${slug}-s`,
            tenantId: tenant.id,
            paymentRequestId: deposit.id,
            reportedStatus: 'SUCCEEDED',
            amountMinor: 30_000,
            currency: 'USD',
            pspFeeMinor: 200,
          })
        const f = () => ingest({ eventId: `${slug}-f`, tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED' })
        await Promise.all(order === 'SUCCEEDED-first' ? [settle(s()), settle(f())] : [settle(f()), settle(s())])
        const svc = await expectConsistent(harness, tenant.id, deposit.id, sid)
        expect(['SUCCEEDED', 'FAILED']).toContain(svc)
        await settle(s())
        await settle(f())
        expect(await expectConsistent(harness, tenant.id, deposit.id, sid)).toBe(svc)
        await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
        expect(await expectConsistent(harness, tenant.id, deposit.id, sid)).toBe(svc)
        if (svc === 'SUCCEEDED') expect(rowsOf(harness, tenant.id, deposit.id)[0]?.pspFeeMinor).toBe(200)
      })
    }
  }

  it('W4：门面报 FAILED 但金额与原单不符（适配器会拒同步）：不得静默不一致——调用结束后服务层与会话一致', async () => {
    const harness = createHarness()
    const { tenant, deposit, sid } = await setupDeposit(harness, 'r3-w4')
    await settle(looseIngest(harness)({ eventId: 'w4-f', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED', amountMinor: 1 }))
    await expectConsistent(harness, tenant.id, deposit.id, sid)
  })

  it('正常 FAILED（无金额）：服务层 FAILED 且会话同步为 FAILED；重放 3 次只生效一次', async () => {
    const harness = createHarness()
    const { tenant, deposit, sid } = await setupDeposit(harness, 'r3-fail-ok')
    const ingest = looseIngest(harness)
    for (let i = 0; i < 3; i += 1) {
      const r = await ingest({ eventId: 'fail-ok', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'FAILED' })
      expect(r.currentStatus).toBe('FAILED')
      expect(r.deduplicated).toBe(i > 0)
    }
    expect(sessionStatus(harness, tenant.id, sid)).toBe('FAILED')
    expect(await expectConsistent(harness, tenant.id, deposit.id, sid)).toBe('FAILED')
  })

  it('跨租户：B 租户经门面对 A 的单报 FAILED 得 not_found；A 会话仍 PENDING、A 单未终结', async () => {
    const harness = createHarness()
    const a = await setupDeposit(harness, 'r3-cross-a')
    const { tenant: tenantB } = await setupT2Tenant(harness, 'r3-cross-b')
    await expectAppError(
      () => looseIngest(harness)({ eventId: 'r3-cross-f', tenantId: tenantB.id, paymentRequestId: a.deposit.id, reportedStatus: 'FAILED' }),
      'not_found',
    )
    expect(sessionStatus(harness, a.tenant.id, a.sid)).toBe('PENDING')
    expect(await expectConsistent(harness, a.tenant.id, a.deposit.id, a.sid)).toBe('PROCESSING')
  })
})
