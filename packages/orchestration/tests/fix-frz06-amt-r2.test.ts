// FIX-FRZ-06-AMT 第二轮独立验收测试（J2-03，由非实现方编写）：锁住安全审查发现 C-2。
//
// 目标行为：运行时门面 runtime.tradePayments.ingestPaymentEvent 在服务层拒收（validation_failed / not_found）时，
// 不得已经把支付适配器里的会话推进（SUCCEEDED 或 FAILED）——适配器会话保持原状态 PENDING；
// 随后的 reconcilePendingPaymentsWithAdapter 不补单、不记流水（repairedCount 为 0）。
// 被拒后换新 eventId 的合法回调正常入账（适配器会话 SUCCEEDED、流水手续费取合法值），重放多次只记 1 笔。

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

describe('FIX-FRZ-06-AMT R2 / C-2 运行时门面：服务层拒收时不得先推进适配器会话', () => {
  const badEvents: ReadonlyArray<{ name: string; slug: string; event: Record<string, unknown> }> = [
    {
      name: 'SUCCEEDED 金额币种正确、手续费为负（-5）',
      slug: 'c2-neg',
      event: { reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD', pspFeeMinor: -5 },
    },
    {
      name: 'SUCCEEDED 金额币种正确、手续费为小数（600.5）',
      slug: 'c2-frac',
      event: { reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD', pspFeeMinor: 600.5 },
    },
    {
      name: 'SUCCEEDED 金额币种正确、手续费超过金额（30001）',
      slug: 'c2-over',
      event: { reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD', pspFeeMinor: 30_001 },
    },
    { name: 'FAILED 带非法手续费（-1）', slug: 'c2-failneg', event: { reportedStatus: 'FAILED', pspFeeMinor: -1 } },
  ]

  for (const c of badEvents) {
    it(`${c.name}：validation_failed ×3；适配器会话仍 PENDING；对账 repairedCount 0、无流水；单据未付`, async () => {
      const harness = createHarness()
      const { tenant, deposit, sid } = await setupDeposit(harness, c.slug)
      const ingest = looseIngest(harness)
      for (let i = 0; i < 3; i += 1) {
        await expectAppError(() => ingest({ eventId: `evt-${c.slug}`, tenantId: tenant.id, paymentRequestId: deposit.id, ...c.event }), 'validation_failed')
      }
      expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')

      for (let i = 0; i < 2; i += 1) {
        const recon = await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
        expect(recon.repairedCount).toBe(0)
      }
      expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
      expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
      expect(await probeStatus(harness, tenant.id, deposit.id)).toBe('PROCESSING')
    })
  }

  it('被拒（手续费 -5）后换新 eventId 合法回调（手续费 600）：SUCCEEDED、适配器会话 SUCCEEDED、流水 1 笔 fee 600；重放 5 次与对账都不多记', async () => {
    const harness = createHarness()
    const { tenant, deposit, sid } = await setupDeposit(harness, 'c2-recover')
    const ingest = looseIngest(harness)
    await expectAppError(
      () =>
        ingest({
          eventId: 'evt-c2-bad',
          tenantId: tenant.id,
          paymentRequestId: deposit.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 30_000,
          currency: 'USD',
          pspFeeMinor: -5,
        }),
      'validation_failed',
    )
    const good = {
      eventId: 'evt-c2-good',
      tenantId: tenant.id,
      paymentRequestId: deposit.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 30_000,
      currency: 'USD',
      pspFeeMinor: 600,
    }
    for (let i = 0; i < 6; i += 1) {
      const res = await ingest(good)
      expect(res.currentStatus).toBe('SUCCEEDED')
      expect(res.deduplicated).toBe(i > 0)
    }
    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
    expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)).repairedCount).toBe(0)
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.pspFeeMinor).toBe(600)
    expect(rows[0]?.netMinor).toBe(29_400)
  })

  it('跨租户：B 租户经门面对 A 的单报 SUCCEEDED（金额正确）得 not_found；A 的适配器会话仍 PENDING、A 对账不补单', async () => {
    const harness = createHarness()
    const a = await setupDeposit(harness, 'c2-cross-a')
    const { tenant: tenantB } = await setupT2Tenant(harness, 'c2-cross-b')
    const ingest = looseIngest(harness)
    await expectAppError(
      () =>
        ingest({
          eventId: 'evt-c2-cross',
          tenantId: tenantB.id,
          paymentRequestId: a.deposit.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 30_000,
          currency: 'USD',
          pspFeeMinor: 600,
        }),
      'not_found',
    )
    expect(harness.runtime.adapters.payment.getSession(a.tenant.id, a.sid)?.status).toBe('PENDING')
    expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(a.tenant.id)).repairedCount).toBe(0)
    expect(harness.runtime.tradePayments.listSettlementRows(a.tenant.id)).toHaveLength(0)
    expect(harness.runtime.tradePayments.listSettlementRows(tenantB.id)).toHaveLength(0)
  })
})
