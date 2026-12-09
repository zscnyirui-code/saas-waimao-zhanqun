// FIX-FRZ-06-AMT-B 独立验收测试（由非实现方编写）：对账按“实收金额币种”核对（规格 B1–B4）。
// 规格：docs/engineering/fix-frz-06-amt-b-spec.md §B
//
// - B1 SUCCEEDED 分支比较 session.settledAmountMinor / settledCurrency 与收款单；实收缺失或不符则跳过
//   （不改状态、不记流水、不计数、不抛错）；不再以 session.amountMinor（应收回显）作为依据。
// - B2 REFUNDED 分支同样要求实收字段存在且一致。
// - B3 REFUNDED 分支处理时记流水、状态 REFUNDED、计数、写审计 payment.reconciled_refunded_from_adapter（metadata 带 externalRef、amountMinor）。
// - B4 只处理本租户 PENDING / PROCESSING 单，重复对账幂等。

import type { HostedPaymentSession, PaymentAdapter } from '@platform/adapters'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { LockedPayoutAccount, MilestonePaymentRequest, TradePaymentsService } from '../src/index.ts'
import { createTradePaymentsService } from '../src/index.ts'

const HOURS_24_MS = 24 * 60 * 60 * 1000
const TENANT_A = '55555555-5555-4555-8555-555555555555'
const TENANT_B = '66666666-6666-4666-8666-666666666666'

/** getSession 结果可被覆盖（模拟支付机构查询结果），其他方法透传真实沙盒适配器 */
function createTamperableAdapter(base: PaymentAdapter) {
  const overrides = new Map<string, Record<string, unknown>>()
  const adapter = new Proxy(base, {
    get(target, prop) {
      if (prop === 'getSession') {
        return (tenantId: string, requestId: string): HostedPaymentSession | null => {
          const session = target.getSession(tenantId, requestId)
          const override = overrides.get(`${tenantId}\0${requestId}`)
          return session && override ? ({ ...session, ...override } as unknown as HostedPaymentSession) : session
        }
      }
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as PaymentAdapter
  return {
    adapter,
    tamper(tenantId: string, requestId: string, patch: Record<string, unknown>) {
      overrides.set(`${tenantId}\0${requestId}`, patch)
    },
    clear(tenantId: string, requestId: string) {
      overrides.delete(`${tenantId}\0${requestId}`)
    },
  }
}

function createHarness() {
  let currentNowMs = Date.parse('2026-12-03T08:00:00.000Z')
  const signingSecret = `amtb-test-${Math.random().toString(36).slice(2)}`
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  const tamperable = createTamperableAdapter(suite.payment)
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const service: TradePaymentsService = createTradePaymentsService({
    paymentAdapter: tamperable.adapter,
    audit,
    signingSecret,
    now: () => new Date(currentNowMs),
  })
  return {
    service,
    payment: suite.payment,
    tamperable,
    auditEntries: entries,
    advanceMs: (ms: number) => {
      currentNowMs += ms
    },
    nowMs: () => currentNowMs,
  }
}
type Harness = ReturnType<typeof createHarness>

function makeCtx(tenantId: string): TenantContext {
  return {
    tenantId,
    userId: `user-owner-${tenantId.slice(0, 4)}`,
    membershipId: `mem-owner-${tenantId.slice(0, 4)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'zh-CN',
    timeZone: 'Asia/Kuala_Lumpur',
    requestId: 'req-fix-frz06-amt-b',
    ip: '203.0.113.31',
    country: 'MY',
  }
}

async function activePayout(h: Harness, ctx: TenantContext): Promise<LockedPayoutAccount> {
  const proposed = await h.service.proposePayoutAccount(ctx, {
    channel: 'AIRWALLEX_DIRECT',
    beneficiaryName: 'Amt B Trading Sdn Bhd',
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

async function setupRequests(h: Harness, tenantId: string, amounts: readonly number[], label: string): Promise<MilestonePaymentRequest[]> {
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
  const out: MilestonePaymentRequest[] = []
  for (const [i, amountMinor] of amounts.entries()) {
    out.push(
      await h.service.createMilestonePaymentLink(ctx, {
        quoteId: quote.id,
        milestoneKind: 'CUSTOM',
        amountMinor,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(h.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: `idem-${label}-${i}`,
      }),
    )
  }
  return out
}

function adapterSessionId(h: Harness, tenantId: string, req: MilestonePaymentRequest): string {
  return h.payment.getSession(tenantId, req.id) ? req.id : decodeURIComponent(req.checkoutUrl.split('/').pop() ?? '')
}

/** 只在适配器侧推进到 SUCCEEDED（带正确金额币种），模拟业务侧回调丢失 */
async function succeedInAdapterOnly(h: Harness, tenantId: string, req: MilestonePaymentRequest, eventId: string): Promise<string> {
  const sid = adapterSessionId(h, tenantId, req)
  const rawBody = JSON.stringify({ eventId, tenantId, requestId: sid, status: 'SUCCEEDED', amountMinor: req.amountMinor, currency: req.currency })
  const res = await h.payment.handleWebhook({ rawBody, signature: h.payment.signWebhookPayload(rawBody) })
  expect(res.accepted).toBe(true)
  return sid
}

/** 只在适配器侧推进到 REFUNDED：先成功收款，再全额退款 */
async function refundInAdapterOnly(h: Harness, tenantId: string, req: MilestonePaymentRequest, label: string): Promise<string> {
  const sid = await succeedInAdapterOnly(h, tenantId, req, `evt-${label}-paid`)
  await h.payment.refundPayment({ tenantId, requestId: sid, amountMinor: req.amountMinor, idempotencyKey: `rf-${label}` })
  expect(h.payment.getSession(tenantId, sid)?.status).toBe('REFUNDED')
  return sid
}

function rowsFor(h: Harness, tenantId: string, req: MilestonePaymentRequest) {
  return h.service.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === req.id)
}

function auditsFor(h: Harness, action: string, req: MilestonePaymentRequest) {
  return h.auditEntries.filter((e) => e.action === action && e.targetId === req.id)
}

/** 状态探针：用一条新的 PROCESSING 事件读当前状态；PENDING 会前进到 PROCESSING，终态不变 */
async function currentStatus(h: Harness, tenantId: string, req: MilestonePaymentRequest, probeEventId: string) {
  const r = await h.service.ingestPaymentEvent({ eventId: probeEventId, tenantId, paymentRequestId: req.id, reportedStatus: 'PROCESSING' })
  return r.currentStatus
}

const SKIP_PATCHES: ReadonlyArray<{ name: string; patch: Record<string, unknown> }> = [
  { name: '实收字段均为 null（仅应收 amountMinor 相符）', patch: { settledAmountMinor: null, settledCurrency: null } },
  { name: '实收金额缺失（undefined）', patch: { settledAmountMinor: undefined } },
  { name: '实收币种缺失（null）', patch: { settledCurrency: null } },
  { name: '实收金额少于收款单（29999）', patch: { settledAmountMinor: 29_999 } },
  { name: '实收金额多于收款单（30001）', patch: { settledAmountMinor: 30_001 } },
  { name: '实收币种不符（JPY）', patch: { settledCurrency: 'JPY' } },
  { name: '实收金额为字符串 "30000"', patch: { settledAmountMinor: '30000' } },
  { name: '实收金额为小数 30000.5', patch: { settledAmountMinor: 30_000.5 } },
  { name: '实收金额超出安全整数', patch: { settledAmountMinor: Number.MAX_SAFE_INTEGER + 2 } },
  { name: '实收币种不是字符串（840）', patch: { settledCurrency: 840 } },
]

// ---------------------------------------------------------------- B1

describe('B1 SUCCEEDED 分支按实收字段核对', () => {
  it('正例：实收与收款单一致 → 补单 SUCCEEDED、记 1 笔流水、计数 1；再对账 3 次计数 0、流水仍 1 笔', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b1-ok')
    if (!req) throw new Error('收款单未创建')
    await succeedInAdapterOnly(h, TENANT_A, req, 'evt-b1-ok')
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
    for (let i = 0; i < 3; i += 1) {
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    }
    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.currency).toBe('USD')
    expect(auditsFor(h, 'payment.reconciled_from_adapter', req)).toHaveLength(1)
    expect(await currentStatus(h, TENANT_A, req, 'evt-b1-ok-probe')).toBe('SUCCEEDED')
  })

  for (const c of SKIP_PATCHES) {
    it(`${c.name}：跳过——repairedCount 0、无流水、无审计、不抛错、状态未改；恢复真实会话后补单 1 次且幂等`, async () => {
      const h = createHarness()
      const [req] = await setupRequests(h, TENANT_A, [30_000], 'b1-skip')
      if (!req) throw new Error('收款单未创建')
      const sid = await succeedInAdapterOnly(h, TENANT_A, req, 'evt-b1-skip')
      h.tamperable.tamper(TENANT_A, sid, c.patch)

      for (let i = 0; i < 3; i += 1) {
        expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
      }
      expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
      expect(auditsFor(h, 'payment.reconciled_from_adapter', req)).toHaveLength(0)
      expect(await currentStatus(h, TENANT_A, req, 'evt-b1-skip-probe')).toBe('PROCESSING')

      h.tamperable.clear(TENANT_A, sid)
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
      expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    })
  }

  it('桩会话：status SUCCEEDED、应收 amountMinor/currency 与收款单相符但没有实收字段 → 必须跳过', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b1-stub')
    if (!req) throw new Error('收款单未创建')
    const sid = adapterSessionId(h, TENANT_A, req)
    // 适配器侧仍 PENDING，覆盖成“仅回显应收”的 SUCCEEDED 会话
    h.tamperable.tamper(TENANT_A, sid, { status: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD', settledAmountMinor: null, settledCurrency: null })
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
    expect(await currentStatus(h, TENANT_A, req, 'evt-b1-stub-probe')).toBe('PROCESSING')
  })

  it('应收回显与实收同时核对：会话 amountMinor 被改成 1、实收相符 → 也必须跳过（计数 0、无流水）', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b1-echo')
    if (!req) throw new Error('收款单未创建')
    const sid = await succeedInAdapterOnly(h, TENANT_A, req, 'evt-b1-echo')
    h.tamperable.tamper(TENANT_A, sid, { amountMinor: 1, settledAmountMinor: 30_000, settledCurrency: 'USD' })
    for (let i = 0; i < 3; i += 1) {
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    }
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
    expect(auditsFor(h, 'payment.reconciled_from_adapter', req)).toHaveLength(0)
    expect(await currentStatus(h, TENANT_A, req, 'evt-b1-echo-probe')).toBe('PROCESSING')
  })

  it('实收币种小写 "usd" 视为一致（大小写不敏感）', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b1-case')
    if (!req) throw new Error('收款单未创建')
    const sid = await succeedInAdapterOnly(h, TENANT_A, req, 'evt-b1-case')
    h.tamperable.tamper(TENANT_A, sid, { settledAmountMinor: 30_000, settledCurrency: 'usd' })
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
  })

  it('同租户一单实收不符、一单一致：只补一致的那单，不中断', async () => {
    const h = createHarness()
    const [bad, good] = await setupRequests(h, TENANT_A, [30_000, 20_000], 'b1-mix')
    if (!bad || !good) throw new Error('收款单未创建')
    const badSid = await succeedInAdapterOnly(h, TENANT_A, bad, 'evt-b1-mix-bad')
    await succeedInAdapterOnly(h, TENANT_A, good, 'evt-b1-mix-good')
    h.tamperable.tamper(TENANT_A, badSid, { settledAmountMinor: 3_000 })
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
    const rows = h.service.listSettlementRows(TENANT_A)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.paymentRequestId).toBe(good.id)
  })
})

// ---------------------------------------------------------------- B2 / B3

describe('B2/B3 REFUNDED 分支', () => {
  it('B3 正例：适配器已全额退款且实收一致 → 状态 REFUNDED、记 1 笔流水、计数 1、写 1 条 payment.reconciled_refunded_from_adapter 审计', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b3-ok')
    if (!req) throw new Error('收款单未创建')
    const sid = await refundInAdapterOnly(h, TENANT_A, req, 'b3-ok')
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)

    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    const audits = auditsFor(h, 'payment.reconciled_refunded_from_adapter', req)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.tenantId).toBe(TENANT_A)
    expect(audits[0]?.targetType).toBe('payment_request')
    const meta = audits[0]?.metadata as Record<string, unknown> | undefined
    expect(meta?.externalRef).toBe(h.payment.getSession(TENANT_A, sid)?.externalRef)
    expect(meta?.amountMinor).toBe(30_000)
    expect(await currentStatus(h, TENANT_A, req, 'evt-b3-ok-probe')).toBe('REFUNDED')
  })

  it('B3/B4 幂等：REFUNDED 补单后再对账 5 次，计数 0、流水仍 1 笔、审计仍 1 条', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b3-idem')
    if (!req) throw new Error('收款单未创建')
    await refundInAdapterOnly(h, TENANT_A, req, 'b3-idem')
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
    for (let i = 0; i < 5; i += 1) {
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    }
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    expect(auditsFor(h, 'payment.reconciled_refunded_from_adapter', req)).toHaveLength(1)
  })

  for (const c of SKIP_PATCHES) {
    it(`B2 ${c.name}：REFUNDED 会话跳过——计数 0、无流水、无审计、状态未改；恢复后补单 1 次`, async () => {
      const h = createHarness()
      const [req] = await setupRequests(h, TENANT_A, [30_000], 'b2-skip')
      if (!req) throw new Error('收款单未创建')
      const sid = await refundInAdapterOnly(h, TENANT_A, req, 'b2-skip')
      h.tamperable.tamper(TENANT_A, sid, c.patch)

      for (let i = 0; i < 3; i += 1) {
        expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
      }
      expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
      expect(auditsFor(h, 'payment.reconciled_refunded_from_adapter', req)).toHaveLength(0)
      expect(await currentStatus(h, TENANT_A, req, 'evt-b2-skip-probe')).toBe('PROCESSING')

      h.tamperable.clear(TENANT_A, sid)
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
      expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    })
  }

  it('B2 桩会话：status REFUNDED 但从未有实收（应收相符、实收 null）→ 跳过', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b2-stub')
    if (!req) throw new Error('收款单未创建')
    const sid = adapterSessionId(h, TENANT_A, req)
    h.tamperable.tamper(TENANT_A, sid, { status: 'REFUNDED', amountMinor: 30_000, currency: 'USD', settledAmountMinor: null, settledCurrency: null })
    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
    expect(auditsFor(h, 'payment.reconciled_refunded_from_adapter', req)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- B4

describe('B4 租户隔离与状态范围', () => {
  it('对账 B 租户不处理 A 租户的单（SUCCEEDED 与 REFUNDED 都不动）；随后对账 A 才补单', async () => {
    const h = createHarness()
    const [paid, refunded] = await setupRequests(h, TENANT_A, [30_000, 20_000], 'b4-iso')
    if (!paid || !refunded) throw new Error('收款单未创建')
    await succeedInAdapterOnly(h, TENANT_A, paid, 'evt-b4-iso-paid')
    await refundInAdapterOnly(h, TENANT_A, refunded, 'b4-iso-ref')

    for (let i = 0; i < 3; i += 1) {
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_B)).repairedCount).toBe(0)
    }
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    expect(h.service.listSettlementRows(TENANT_B)).toHaveLength(0)
    expect(h.auditEntries.filter((e) => e.action.startsWith('payment.reconciled'))).toHaveLength(0)

    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(2)
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(2)
    expect(h.service.listSettlementRows(TENANT_B)).toHaveLength(0)
  })

  it('已由回调入账为 SUCCEEDED 的单，适配器侧后来变 REFUNDED：对账不再处理（不是 PENDING/PROCESSING），流水仍 1 笔、无退款对账审计', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'b4-done')
    if (!req) throw new Error('收款单未创建')
    await succeedInAdapterOnly(h, TENANT_A, req, 'evt-b4-done-paid')
    await h.service.ingestPaymentEvent({
      eventId: 'evt-b4-done-biz',
      tenantId: TENANT_A,
      paymentRequestId: req.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 30_000,
      currency: 'USD',
    })
    const sid = adapterSessionId(h, TENANT_A, req)
    await h.payment.refundPayment({ tenantId: TENANT_A, requestId: sid, amountMinor: 30_000, idempotencyKey: 'rf-b4-done' })

    expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
    expect(auditsFor(h, 'payment.reconciled_refunded_from_adapter', req)).toHaveLength(0)
  })
})
