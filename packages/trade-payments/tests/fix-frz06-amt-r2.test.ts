// FIX-FRZ-06-AMT 第二轮独立验收测试（J2-03，由非实现方编写），锁住安全审查发现 C-1。
//
// 目标行为：SUCCEEDED 回调里会让结算流水写入失败的输入（pspFeeMinor 超过收款单金额，或为负数、非整数）必须在任何写入之前拒收：
// - 抛 AppError('validation_failed')；
// - 收款单状态不变（PENDING 仍 PENDING，DISPUTED 仍 DISPUTED）；
// - 不写结算流水、不写任何审计（含 payment.succeeded）、不新建争议；
// - 不占用该 eventId（同一 eventId 重放仍被拒，而不是 deduplicated:true；改正后同一 eventId 可被正常受理）；
// - 之后换新 eventId 带合法手续费的 SUCCEEDED 正常入账，重放多次只记 1 笔。
// 不变式：收款单只要处于 SUCCEEDED，就必须恰好有 1 笔结算流水。
// 手续费合法区间为 [0, amountMinor]（手续费等于金额、净额为 0 属合法）。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, Role, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { LockedPayoutAccount, MilestonePaymentRequest, TradePaymentsService } from '../src/index.ts'
import { createTradePaymentsService } from '../src/index.ts'

const HOURS_24_MS = 24 * 60 * 60 * 1000
const TENANT_A = '33333333-3333-4333-8333-333333333333'
const TENANT_B = '44444444-4444-4444-8444-444444444444'

function createHarness() {
  let currentNowMs = Date.parse('2026-12-03T08:00:00.000Z')
  const signingMaterial = `amt-r2-${Math.random().toString(36).slice(2)}`
  const suite = createAdapterSuite({ profile: 'local', signingSecret: signingMaterial })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const service: TradePaymentsService = createTradePaymentsService({
    paymentAdapter: suite.payment,
    audit,
    signingSecret: signingMaterial,
    now: () => new Date(currentNowMs),
  })
  return {
    service,
    payment: suite.payment,
    auditEntries: entries,
    advanceMs: (ms: number) => {
      currentNowMs += ms
    },
    nowMs: () => currentNowMs,
  }
}
type Harness = ReturnType<typeof createHarness>

function makeCtx(tenantId: string, role: Role = 'OWNER'): TenantContext {
  return {
    tenantId,
    userId: `user-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    membershipId: `mem-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    role,
    grants: [],
    trustLevel: 'T2',
    locale: 'zh-CN',
    timeZone: 'Asia/Kuala_Lumpur',
    requestId: 'req-fix-frz06-amt-r2',
    ip: '203.0.113.31',
    country: 'MY',
  }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCode: AppError['code']): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(expectedCode)
}

async function activePayout(h: Harness, ctx: TenantContext): Promise<LockedPayoutAccount> {
  const proposed = await h.service.proposePayoutAccount(ctx, {
    channel: 'AIRWALLEX_DIRECT',
    beneficiaryName: 'Fee Check Trading Sdn Bhd',
    maskedAccountDisplay: 'AWX ****5678',
    stepUpVerified: true,
    ownerConsented: true,
  })
  if (proposed.status === 'ACTIVE_LOCKED') return proposed
  h.advanceMs(HOURS_24_MS + 1_000)
  const matched = h.service.activateMaturedPayoutAccounts(ctx.tenantId).find((a) => a.id === proposed.id)
  expect(matched?.status).toBe('ACTIVE_LOCKED')
  return matched as LockedPayoutAccount
}

async function setupRequest(h: Harness, tenantId: string, amountMinor: number, label: string): Promise<MilestonePaymentRequest> {
  const ctx = makeCtx(tenantId)
  const payout = await activePayout(h, ctx)
  const draft = await h.service.createQuoteDraft(ctx, {
    inquiryId: `inq-${label}`,
    currency: 'USD',
    incoterm: 'FOB',
    lines: [{ sku: 'PUMP-200', description: 'Centrifugal Pump 200L', quantity: 10, unitPriceMinor: 10_000 }],
    payoutAccountId: payout.id,
    validUntilIso: new Date(h.nowMs() + 7 * HOURS_24_MS).toISOString(),
  })
  const quote = await h.service.approveAndSendQuote(ctx, draft.id)
  return h.service.createMilestonePaymentLink(ctx, {
    quoteId: quote.id,
    milestoneKind: 'CUSTOM',
    amountMinor,
    channel: 'AIRWALLEX_DIRECT',
    expiresAtIso: new Date(h.nowMs() + HOURS_24_MS).toISOString(),
    idempotencyKey: `idem-${label}`,
  })
}

type IngestInput = Omit<Parameters<TradePaymentsService['ingestPaymentEvent']>[0], 'amountMinor' | 'currency' | 'pspFeeMinor'> & {
  amountMinor?: unknown
  currency?: unknown
  pspFeeMinor?: unknown
}

function ingest(h: Harness, input: IngestInput) {
  return h.service.ingestPaymentEvent(input as Parameters<TradePaymentsService['ingestPaymentEvent']>[0])
}

function rowsFor(h: Harness, tenantId: string, req: MilestonePaymentRequest) {
  return h.service.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === req.id)
}

function succeededAudits(h: Harness, req: MilestonePaymentRequest) {
  return h.auditEntries.filter((e) => e.action === 'payment.succeeded' && e.targetId === req.id)
}

function succeededEvent(tenantId: string, req: MilestonePaymentRequest, eventId: string, pspFeeMinor: unknown) {
  return {
    eventId,
    tenantId,
    paymentRequestId: req.id,
    reportedStatus: 'SUCCEEDED' as const,
    amountMinor: req.amountMinor,
    currency: req.currency,
    pspFeeMinor,
  }
}

/** 状态探针：PENDING 收到 PROCESSING 会前进到 PROCESSING；SUCCEEDED / DISPUTED 不动 */
async function probeStatus(h: Harness, tenantId: string, req: MilestonePaymentRequest, probeEventId: string) {
  return (await ingest(h, { eventId: probeEventId, tenantId, paymentRequestId: req.id, reportedStatus: 'PROCESSING' })).currentStatus
}

async function expectRefundBlocked(h: Harness, tenantId: string, req: MilestonePaymentRequest, key: string) {
  await expectAppError(
    () => h.service.refundMilestonePayment(makeCtx(tenantId), { paymentRequestId: req.id, amountMinor: 100, stepUpVerified: true, idempotencyKey: key }),
    'invalid_state',
  )
}

// ---------------------------------------------------------------- PENDING -> SUCCEEDED

describe('FIX-FRZ-06-AMT R2 / C-1：PENDING 收到 SUCCEEDED 时，手续费非法必须在任何写入前拒收', () => {
  const badFees: ReadonlyArray<{ name: string; fee: unknown }> = [
    { name: '手续费比金额多 1（30001）', fee: 30_001 },
    { name: '手续费远超金额（99999）', fee: 99_999 },
    { name: '手续费为负（-1）', fee: -1 },
    { name: '手续费为小数（600.5）', fee: 600.5 },
  ]

  for (const c of badFees) {
    it(`${c.name}：validation_failed；状态仍 PENDING、无流水、无任何审计、eventId 不被占用；重放 3 次仍被拒`, async () => {
      const h = createHarness()
      const req = await setupRequest(h, TENANT_A, 30_000, 'fee-pending')
      const auditCountBefore = h.auditEntries.length
      const event = succeededEvent(TENANT_A, req, 'evt-fee-bad', c.fee)

      for (let i = 0; i < 3; i += 1) {
        await expectAppError(() => ingest(h, event), 'validation_failed')
      }

      expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
      expect(succeededAudits(h, req)).toHaveLength(0)
      expect(h.auditEntries.length).toBe(auditCountBefore)
      expect(h.service.getDisputes(TENANT_A)).toHaveLength(0)
      await expectRefundBlocked(h, TENANT_A, req, 'rf-fee-bad')
      // 状态仍是 PENDING：PROCESSING 探针能把它推进到 PROCESSING（若已被误写成 SUCCEEDED 则停在 SUCCEEDED）
      expect(await probeStatus(h, TENANT_A, req, 'evt-fee-bad-probe')).toBe('PROCESSING')
    })
  }

  it('手续费超额被拒后，同一 eventId 改正手续费重发：被正常受理（deduplicated:false）并入账 1 笔', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-same-evt')
    await expectAppError(() => ingest(h, succeededEvent(TENANT_A, req, 'evt-fee-same', 30_001)), 'validation_failed')

    const fixed = await ingest(h, succeededEvent(TENANT_A, req, 'evt-fee-same', 600))
    expect(fixed.deduplicated).toBe(false)
    expect(fixed.currentStatus).toBe('SUCCEEDED')
    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.pspFeeMinor).toBe(600)
    expect(rows[0]?.netMinor).toBe(29_400)
    expect(succeededAudits(h, req)).toHaveLength(1)
  })

  it('手续费超额被拒后，换新 eventId 带合法手续费正常入账；重放 10 次只记 1 笔、只有 1 条 payment.succeeded 审计', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-recover')
    await expectAppError(() => ingest(h, succeededEvent(TENANT_A, req, 'evt-fee-over', 30_001)), 'validation_failed')

    const good = succeededEvent(TENANT_A, req, 'evt-fee-good', 900)
    for (let i = 0; i < 10; i += 1) {
      const res = await ingest(h, good)
      expect(res.deduplicated).toBe(i > 0)
      expect(res.currentStatus).toBe('SUCCEEDED')
    }
    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.currency).toBe('USD')
    expect(rows[0]?.pspFeeMinor).toBe(900)
    expect(rows[0]?.netMinor).toBe(29_100)
    const audits = succeededAudits(h, req)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.metadata?.pspFeeMinor).toBe(900)
  })

  it('PROCESSING 之后收到手续费超额的 SUCCEEDED：同样拒收，状态停在 PROCESSING（再报 PROCESSING 不变），无流水', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-processing')
    expect((await ingest(h, { eventId: 'evt-proc', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'PROCESSING' })).currentStatus).toBe(
      'PROCESSING',
    )
    await expectAppError(() => ingest(h, succeededEvent(TENANT_A, req, 'evt-proc-over', 30_001)), 'validation_failed')
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    expect(succeededAudits(h, req)).toHaveLength(0)
    // 仍是 PROCESSING：FAILED 可以把未付单打为 FAILED（已 SUCCEEDED 则不会倒退）
    expect((await ingest(h, { eventId: 'evt-proc-fail', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'FAILED' })).currentStatus).toBe('FAILED')
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
  })

  it('边界：手续费恰好等于金额（30000）合法，入账 1 笔、净额 0', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-equal')
    const res = await ingest(h, succeededEvent(TENANT_A, req, 'evt-fee-equal', 30_000))
    expect(res.currentStatus).toBe('SUCCEEDED')
    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.pspFeeMinor).toBe(30_000)
    expect(rows[0]?.netMinor).toBe(0)
  })

  it('不变式：一串混合回调（超额、负数、合法、重放、晚到 PROCESSING）之后，SUCCEEDED 的单恰好 1 笔流水', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-mixed')
    const seq: Array<[string, unknown]> = [
      ['evt-mx-1', 30_001],
      ['evt-mx-2', -5],
      ['evt-mx-1', 30_001],
      ['evt-mx-3', 300],
      ['evt-mx-4', 40_000],
      ['evt-mx-3', 300],
    ]
    let lastStatus = ''
    for (const [eventId, fee] of seq) {
      try {
        lastStatus = (await ingest(h, succeededEvent(TENANT_A, req, eventId, fee))).currentStatus
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
      }
      const status = await probeStatus(h, TENANT_A, req, `probe-${eventId}-${String(fee)}-${Math.random()}`)
      if (status === 'SUCCEEDED') {
        expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
      } else {
        expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
      }
    }
    expect(lastStatus).toBe('SUCCEEDED')
    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.pspFeeMinor).toBe(300)
    expect(succeededAudits(h, req)).toHaveLength(1)
  })

  it('跨租户：B 租户对 A 的单报手续费超额的 SUCCEEDED 得 not_found；A 的单不受影响，随后 A 合法回调入账 1 笔，B 无流水', async () => {
    const h = createHarness()
    const req = await setupRequest(h, TENANT_A, 30_000, 'fee-cross')
    await expectAppError(() => ingest(h, succeededEvent(TENANT_B, req, 'evt-cross-over', 30_001)), 'not_found')
    await expectAppError(() => ingest(h, succeededEvent(TENANT_B, req, 'evt-cross-ok', 600)), 'not_found')
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    expect(h.service.listSettlementRows(TENANT_B)).toHaveLength(0)

    const ok = await ingest(h, succeededEvent(TENANT_A, req, 'evt-cross-over', 600))
    expect(ok.deduplicated).toBe(false)
    expect(ok.currentStatus).toBe('SUCCEEDED')
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    expect(h.service.listSettlementRows(TENANT_B)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- DISPUTED -> SUCCEEDED

describe('FIX-FRZ-06-AMT R2 / C-1：DISPUTED（尚未记账）收到 SUCCEEDED 时，手续费非法必须在任何写入前拒收', () => {
  async function disputedWithoutLedger(h: Harness, label: string) {
    const req = await setupRequest(h, TENANT_A, 30_000, label)
    const res = await ingest(h, { eventId: `evt-${label}-open`, tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'DISPUTED' })
    expect(res.currentStatus).toBe('DISPUTED')
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    expect(h.service.getDisputes(TENANT_A)).toHaveLength(1)
    return req
  }

  for (const fee of [30_001, 99_999, -1] as const) {
    it(`手续费 ${fee}：validation_failed；仍 DISPUTED、无流水、无新审计、争议仍 1 条、eventId 不被占用；重放 3 次仍被拒`, async () => {
      const h = createHarness()
      const req = await disputedWithoutLedger(h, `disp-${fee < 0 ? 'neg' : fee}`)
      const auditCountBefore = h.auditEntries.length
      const event = succeededEvent(TENANT_A, req, 'evt-disp-bad', fee)
      for (let i = 0; i < 3; i += 1) {
        await expectAppError(() => ingest(h, event), 'validation_failed')
      }
      expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
      expect(succeededAudits(h, req)).toHaveLength(0)
      expect(h.auditEntries.length).toBe(auditCountBefore)
      expect(h.service.getDisputes(TENANT_A)).toHaveLength(1)
      await expectRefundBlocked(h, TENANT_A, req, `rf-disp-${fee}`)

      // 改正后同一 eventId 被正常受理：恢复 SUCCEEDED，补记 1 笔流水
      const fixed = await ingest(h, succeededEvent(TENANT_A, req, 'evt-disp-bad', 750))
      expect(fixed.deduplicated).toBe(false)
      expect(fixed.currentStatus).toBe('SUCCEEDED')
      const rows = rowsFor(h, TENANT_A, req)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.pspFeeMinor).toBe(750)
      expect(rows[0]?.netMinor).toBe(29_250)
      expect(succeededAudits(h, req)).toHaveLength(1)
    })
  }

  it('争议中超额被拒后，换新 eventId 合法回调恢复 SUCCEEDED；重放 10 次只记 1 笔', async () => {
    const h = createHarness()
    const req = await disputedWithoutLedger(h, 'disp-recover')
    await expectAppError(() => ingest(h, succeededEvent(TENANT_A, req, 'evt-dr-over', 30_001)), 'validation_failed')
    const good = succeededEvent(TENANT_A, req, 'evt-dr-good', 600)
    for (let i = 0; i < 10; i += 1) {
      const res = await ingest(h, good)
      expect(res.deduplicated).toBe(i > 0)
      expect(res.currentStatus).toBe('SUCCEEDED')
    }
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    expect(succeededAudits(h, req)).toHaveLength(1)
  })
})
