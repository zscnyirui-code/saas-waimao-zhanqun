// FIX-FRZ-06-AMT 独立验收测试（J2-03，由非实现方编写）。
// 所有者 2026-12-03 裁定：收款成功（SUCCEEDED）回调必须带金额（amountMinor，最小货币单位整数）和币种（currency），
// 缺失或与收款单不符一律拒收、不入账。
//
// 本文件约定的服务层契约（trade-payments）：
// - ingestPaymentEvent 新增可选入参 amountMinor / currency；reportedStatus 为 SUCCEEDED 时二者必填且须与收款单一致
//   （币种按大小写不敏感比较），否则抛 AppError('validation_failed')，且：状态不变、不写结算流水、不写 payment.succeeded 审计、
//   不占用该 eventId（同一 eventId 重放仍被拒，而不是返回 deduplicated:true）。
// - 非 SUCCEEDED 事件（PROCESSING / FAILED / DISPUTED）不强制带金额。
// - reconcilePendingPaymentsWithAdapter 主动对账补单时同样核对适配器会话的金额与币种，不符（或缺失）不补单、不记流水、
//   不计入 repairedCount，也不得中断同租户其他单据的补单（不抛错）。

import type { HostedPaymentSession, PaymentAdapter } from '@platform/adapters'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, Role, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { LockedPayoutAccount, MilestonePaymentRequest, TradePaymentsService } from '../src/index.ts'
import { createTradePaymentsService } from '../src/index.ts'

const HOURS_24_MS = 24 * 60 * 60 * 1000
const TENANT_A = '33333333-3333-4333-8333-333333333333'
const TENANT_B = '44444444-4444-4444-8444-444444444444'

/** 可在对账时改写适配器会话金额/币种（模拟 PSP 查询结果与收款单不符） */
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
  const signingSecret = `amt-test-${Math.random().toString(36).slice(2)}`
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

function makeCtx(tenantId: string, role: Role = 'OWNER', userId?: string): TenantContext {
  return {
    tenantId,
    userId: userId ?? `user-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    membershipId: `mem-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    role,
    grants: [],
    trustLevel: 'T2',
    locale: 'zh-CN',
    timeZone: 'Asia/Kuala_Lumpur',
    requestId: 'req-fix-frz06-amt',
    ip: '203.0.113.30',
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
    beneficiaryName: 'Amt Check Trading Sdn Bhd',
    maskedAccountDisplay: 'AWX ****4321',
    stepUpVerified: true,
    ownerConsented: true,
  })
  if (proposed.status === 'ACTIVE_LOCKED') return proposed
  h.advanceMs(HOURS_24_MS + 1_000)
  const matched = h.service.activateMaturedPayoutAccounts(ctx.tenantId).find((a) => a.id === proposed.id)
  expect(matched?.status).toBe('ACTIVE_LOCKED')
  return matched as LockedPayoutAccount
}

/** 报价 USD 10 × 10000；按需开若干笔收款单 */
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

/** 只在适配器侧把单子推进到 SUCCEEDED（带正确金额币种），模拟业务侧回调丢失 */
async function succeedInAdapterOnly(h: Harness, tenantId: string, req: MilestonePaymentRequest, eventId: string): Promise<string> {
  const sid = adapterSessionId(h, tenantId, req)
  const rawBody = JSON.stringify({ eventId, tenantId, requestId: sid, status: 'SUCCEEDED', amountMinor: req.amountMinor, currency: req.currency })
  const res = await h.payment.handleWebhook({ rawBody, signature: h.payment.signWebhookPayload(rawBody) })
  expect(res.accepted).toBe(true)
  return sid
}

type IngestInput = Parameters<TradePaymentsService['ingestPaymentEvent']>[0] & { amountMinor?: unknown; currency?: unknown }

function ingest(h: Harness, input: IngestInput) {
  return h.service.ingestPaymentEvent(input as Parameters<TradePaymentsService['ingestPaymentEvent']>[0])
}

function rowsFor(h: Harness, tenantId: string, req: MilestonePaymentRequest) {
  return h.service.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === req.id)
}

function succeededAudits(h: Harness, req: MilestonePaymentRequest) {
  return h.auditEntries.filter((e) => e.action === 'payment.succeeded' && e.targetId === req.id)
}

/** 状态探针：仍为 PENDING 的单收到 PROCESSING 会前进到 PROCESSING；已 SUCCEEDED 的不会 */
async function probeStillUnpaid(h: Harness, tenantId: string, req: MilestonePaymentRequest, probeEventId: string) {
  const probe = await ingest(h, { eventId: probeEventId, tenantId, paymentRequestId: req.id, reportedStatus: 'PROCESSING' })
  expect(probe.currentStatus).toBe('PROCESSING')
}

// ---------------------------------------------------------------- 1. ingestPaymentEvent 拒收

describe('FIX-FRZ-06-AMT ingestPaymentEvent：SUCCEEDED 必须带与收款单一致的金额和币种', () => {
  const badCases: ReadonlyArray<{ name: string; extra: Record<string, unknown> }> = [
    { name: '缺 amountMinor', extra: { currency: 'USD' } },
    { name: '缺 currency', extra: { amountMinor: 30_000 } },
    { name: '金额与币种都缺', extra: {} },
    { name: '少付（29999 USD）', extra: { amountMinor: 29_999, currency: 'USD' } },
    { name: '多付（30001 USD）', extra: { amountMinor: 30_001, currency: 'USD' } },
    { name: '币种不符（30000 JPY）', extra: { amountMinor: 30_000, currency: 'JPY' } },
    { name: 'amountMinor 是字符串 "30000"', extra: { amountMinor: '30000', currency: 'USD' } },
    { name: 'amountMinor 是小数 30000.5', extra: { amountMinor: 30_000.5, currency: 'USD' } },
    { name: 'currency 为空串', extra: { amountMinor: 30_000, currency: '' } },
  ]

  for (const c of badCases) {
    it(`${c.name}：抛 validation_failed，状态不变、无结算流水、无 payment.succeeded 审计；重放 3 次仍被拒`, async () => {
      const h = createHarness()
      const [req] = await setupRequests(h, TENANT_A, [30_000], 'bad')
      if (!req) throw new Error('收款单未创建')
      const event = { eventId: 'evt-amt-bad', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED' as const, pspFeeMinor: 600, ...c.extra }

      for (let i = 0; i < 3; i += 1) {
        await expectAppError(() => ingest(h, event), 'validation_failed')
      }

      expect(rowsFor(h, TENANT_A, req)).toHaveLength(0)
      expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
      expect(succeededAudits(h, req)).toHaveLength(0)
      await expectAppError(
        () =>
          h.service.refundMilestonePayment(makeCtx(TENANT_A), { paymentRequestId: req.id, amountMinor: 100, stepUpVerified: true, idempotencyKey: 'rf-bad' }),
        'invalid_state',
      )
      await probeStillUnpaid(h, TENANT_A, req, 'evt-amt-bad-probe')
    })
  }

  it('被拒之后，同一收款单换新 eventId 带正确金额币种的 SUCCEEDED 正常入账；重放 10 次只记 1 笔', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'recover')
    if (!req) throw new Error('收款单未创建')

    await expectAppError(
      () => ingest(h, { eventId: 'evt-rec-noamt', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED', pspFeeMinor: 600 }),
      'validation_failed',
    )
    await expectAppError(
      () => ingest(h, { eventId: 'evt-rec-short', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED', amountMinor: 1, currency: 'USD' }),
      'validation_failed',
    )

    const good = {
      eventId: 'evt-rec-good',
      tenantId: TENANT_A,
      paymentRequestId: req.id,
      reportedStatus: 'SUCCEEDED' as const,
      amountMinor: 30_000,
      currency: 'USD',
      pspFeeMinor: 600,
    }
    const first = await ingest(h, good)
    expect(first.deduplicated).toBe(false)
    expect(first.currentStatus).toBe('SUCCEEDED')
    for (let i = 0; i < 9; i += 1) {
      const replay = await ingest(h, good)
      expect(replay.deduplicated).toBe(true)
      expect(replay.currentStatus).toBe('SUCCEEDED')
    }

    const rows = rowsFor(h, TENANT_A, req)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.currency).toBe('USD')
    expect(rows[0]?.pspFeeMinor).toBe(600)
    expect(rows[0]?.netMinor).toBe(29_400)
    expect(succeededAudits(h, req)).toHaveLength(1)
  })

  it('币种大小写不敏感：30000 "usd" 视为一致，正常入账', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'lower')
    if (!req) throw new Error('收款单未创建')
    const res = await ingest(h, {
      eventId: 'evt-lower',
      tenantId: TENANT_A,
      paymentRequestId: req.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 30_000,
      currency: 'usd',
    })
    expect(res.currentStatus).toBe('SUCCEEDED')
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
  })

  it('用小额单的金额给大额单报成功（30000 报给 70000 的单）：拒收，大额单不入账，小额单也不受影响', async () => {
    const h = createHarness()
    const [small, big] = await setupRequests(h, TENANT_A, [30_000, 70_000], 'swap')
    if (!small || !big) throw new Error('收款单未创建')
    await expectAppError(
      () => ingest(h, { eventId: 'evt-swap', tenantId: TENANT_A, paymentRequestId: big.id, reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD' }),
      'validation_failed',
    )
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    await probeStillUnpaid(h, TENANT_A, big, 'evt-swap-probe-big')
    await probeStillUnpaid(h, TENANT_A, small, 'evt-swap-probe-small')
  })

  it('非 SUCCEEDED 事件不强制带金额：PROCESSING / FAILED 不带金额照常推进', async () => {
    const h = createHarness()
    const [a, b] = await setupRequests(h, TENANT_A, [30_000, 20_000], 'nonsucc')
    if (!a || !b) throw new Error('收款单未创建')
    expect((await ingest(h, { eventId: 'evt-ns-proc', tenantId: TENANT_A, paymentRequestId: a.id, reportedStatus: 'PROCESSING' })).currentStatus).toBe(
      'PROCESSING',
    )
    expect((await ingest(h, { eventId: 'evt-ns-fail', tenantId: TENANT_A, paymentRequestId: b.id, reportedStatus: 'FAILED' })).currentStatus).toBe('FAILED')
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
  })

  it('争议胜诉恢复 SUCCEEDED 同样必须带金额：不带金额被拒仍为 DISPUTED；带正确金额恢复 SUCCEEDED 且流水仍只有 1 笔', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'dispute')
    if (!req) throw new Error('收款单未创建')
    await ingest(h, { eventId: 'evt-dp-paid', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD' })
    expect((await ingest(h, { eventId: 'evt-dp-open', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'DISPUTED' })).currentStatus).toBe(
      'DISPUTED',
    )

    await expectAppError(
      () => ingest(h, { eventId: 'evt-dp-won-noamt', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED' }),
      'validation_failed',
    )
    await expectAppError(
      () =>
        ingest(h, {
          eventId: 'evt-dp-won-jpy',
          tenantId: TENANT_A,
          paymentRequestId: req.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 30_000,
          currency: 'JPY',
        }),
      'validation_failed',
    )
    const probe = await ingest(h, { eventId: 'evt-dp-probe', tenantId: TENANT_A, paymentRequestId: req.id, reportedStatus: 'PROCESSING' })
    expect(probe.currentStatus).toBe('DISPUTED')

    const won = await ingest(h, {
      eventId: 'evt-dp-won',
      tenantId: TENANT_A,
      paymentRequestId: req.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 30_000,
      currency: 'USD',
    })
    expect(won.currentStatus).toBe('SUCCEEDED')
    expect(rowsFor(h, TENANT_A, req)).toHaveLength(1)
  })

  it('跨租户：B 租户带正确金额币种的 SUCCEEDED 也不能把 A 租户的单记为已收（not_found），A、B 都无流水', async () => {
    const h = createHarness()
    const [req] = await setupRequests(h, TENANT_A, [30_000], 'cross')
    if (!req) throw new Error('收款单未创建')
    await expectAppError(
      () =>
        ingest(h, { eventId: 'evt-cross', tenantId: TENANT_B, paymentRequestId: req.id, reportedStatus: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD' }),
      'not_found',
    )
    expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
    expect(h.service.listSettlementRows(TENANT_B)).toHaveLength(0)
    await probeStillUnpaid(h, TENANT_A, req, 'evt-cross-probe')
  })
})

// ---------------------------------------------------------------- 2. 主动对账补单核对金额

describe('FIX-FRZ-06-AMT reconcilePendingPaymentsWithAdapter：补单同样核对金额与币种', () => {
  const tamperCases: ReadonlyArray<{ name: string; patch: Record<string, unknown> }> = [
    { name: '适配器会话金额少于收款单（1 USD 分）', patch: { amountMinor: 1 } },
    { name: '适配器会话金额多于收款单（30001）', patch: { amountMinor: 30_001 } },
    { name: '适配器会话币种不符（JPY）', patch: { currency: 'JPY' } },
    { name: '适配器会话缺金额', patch: { amountMinor: undefined } },
    { name: '适配器会话缺币种', patch: { currency: undefined } },
  ]

  for (const c of tamperCases) {
    it(`${c.name}：不补单、不记流水、repairedCount 为 0、不抛错；会话恢复一致后再对账补单 1 次且幂等`, async () => {
      const h = createHarness()
      const [req] = await setupRequests(h, TENANT_A, [30_000], 'recon-bad')
      if (!req) throw new Error('收款单未创建')
      const sid = await succeedInAdapterOnly(h, TENANT_A, req, 'evt-recon-psp')
      h.tamperable.tamper(TENANT_A, sid, c.patch)

      for (let i = 0; i < 3; i += 1) {
        const res = await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)
        expect(res.repairedCount).toBe(0)
      }
      expect(h.service.listSettlementRows(TENANT_A)).toHaveLength(0)
      await expectAppError(
        () =>
          h.service.refundMilestonePayment(makeCtx(TENANT_A), { paymentRequestId: req.id, amountMinor: 100, stepUpVerified: true, idempotencyKey: 'rf-recon' }),
        'invalid_state',
      )

      h.tamperable.clear(TENANT_A, sid)
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(1)
      expect((await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)).repairedCount).toBe(0)
      const rows = rowsFor(h, TENANT_A, req)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.grossMinor).toBe(30_000)
      expect(rows[0]?.currency).toBe('USD')
    })
  }

  it('同租户一单金额不符、一单一致：只补一致的那单（repairedCount 1），不符的那单不入账', async () => {
    const h = createHarness()
    const [bad, good] = await setupRequests(h, TENANT_A, [30_000, 20_000], 'recon-mix')
    if (!bad || !good) throw new Error('收款单未创建')
    const badSid = await succeedInAdapterOnly(h, TENANT_A, bad, 'evt-mix-bad')
    await succeedInAdapterOnly(h, TENANT_A, good, 'evt-mix-good')
    h.tamperable.tamper(TENANT_A, badSid, { amountMinor: 3_000 })

    const res = await h.service.reconcilePendingPaymentsWithAdapter(TENANT_A)
    expect(res.repairedCount).toBe(1)
    const rows = h.service.listSettlementRows(TENANT_A)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.paymentRequestId).toBe(good.id)
    expect(rows[0]?.grossMinor).toBe(20_000)
    await probeStillUnpaid(h, TENANT_A, bad, 'evt-mix-probe')
  })
})
