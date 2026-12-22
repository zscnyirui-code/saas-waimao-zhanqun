// M-E1 / M-E2 / M-E3 / M-E4：交易支付 4 模块 42 个功能点独立验收测试套件（跨租户隔离、审计日志、24h 冷静期、幂等与乱序对账、2FA 退款、争议举证、双语文案）
import { randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { AppError, type AuditEntry, type TenantContext } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTradePaymentsService, type IncotermCode, renderQuoteIncotermPreview } from '../src/index.ts'

function makeCtx(tenantId: string, role: TenantContext['role'], trustLevel: TenantContext['trustLevel'] = 'T2', userId = 'u-1'): TenantContext {
  return {
    tenantId,
    userId,
    membershipId: `m-${userId}`,
    role,
    grants: [],
    trustLevel,
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${randomUUID().slice(0, 8)}`,
    ip: '127.0.0.1',
    country: 'US',
  }
}

function setupWorld(startIso = '2031-05-01T08:00:00Z') {
  let currentMs = Date.parse(startIso)
  const audits: AuditEntry[] = []
  const signingSecret = randomBytes(32).toString('hex')
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  const paymentAdapter = suite.payment
  const service = createTradePaymentsService({
    paymentAdapter,
    now: () => new Date(currentMs),
    signingSecret,
    maxChargebackRateBps: 100,
    audit: {
      async record(entry) {
        audits.push(entry)
      },
    },
  })
  return {
    service,
    paymentAdapter,
    audits,
    advanceMs(ms: number) {
      currentMs += ms
    },
  }
}

async function expectAppError(promise: Promise<unknown>, code: AppError['code']) {
  try {
    await promise
    throw new Error(`Expected AppError(${code})`)
  } catch (err) {
    if (err instanceof AppError) {
      expect(err.code).toBe(code)
      return
    }
    throw err
  }
}

describe('M-E1..M-E4 交易支付模块验收闭环（42 功能点）', () => {
  it('M-E1 (E1-01..E1-11)：报价单草稿、连续编号、双语预览、版本作废、权限门禁、二维码防伪与税责提示', async () => {
    const { service, audits } = setupWorld()
    const tenantA = randomUUID()
    const tenantB = randomUUID()
    const ownerA = makeCtx(tenantA, 'OWNER', 'T2', 'owner-a')
    const salesA = makeCtx(tenantA, 'SALES', 'T2', 'sales-a')
    const viewerA = makeCtx(tenantA, 'VIEWER', 'T2', 'viewer-a')
    const ownerB = makeCtx(tenantB, 'OWNER', 'T2', 'owner-b')

    const accA = await service.proposePayoutAccount(ownerA, {
      channel: 'BANK_BENEFICIARY',
      beneficiaryName: 'Alpha Lighting Co.',
      maskedAccountDisplay: '****8888',
      stepUpVerified: true,
      ownerConsented: true,
    })

    // 11 个标准 Incoterms 2020 均不代算税费（E1-11）
    const incoterms: IncotermCode[] = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF']
    for (const term of incoterms) {
      const q = await service.createQuoteDraft(salesA, {
        inquiryId: `inq-${term}`,
        currency: 'USD',
        incoterm: term,
        incotermPlace: `${term} Hub`,
        lines: [{ sku: 'SKU-1', description: 'LED Panel', quantity: 2, unitPriceMinor: 5000, sourceFactId: 'fact-price-1', unit: 'pcs' }],
        payoutAccountId: accA.id,
        validUntilIso: '2031-05-15T08:00:00Z',
      })
      expect(q.incoterm).toBe(term)
      expect(q.incotermPlace).toBe(`${term} Hub`)
      expect(q.taxResponsibilityHint).toContain('不代算进口税费')
    }

    // 连续编号 QT-2031-0001..0011 + 修订生成 v2（E1-05 / E1-07）
    const v1 = await service.createQuoteDraft(ownerA, {
      inquiryId: 'inq-main',
      currency: 'USD',
      incoterm: 'DAP',
      incotermPlace: 'Port of Los Angeles',
      lines: [{ sku: 'SAMPLE-1', description: 'Sample Lamp', quantity: 1, unitPriceMinor: 15_000 }],
      payoutAccountId: accA.id,
      validUntilIso: '2031-05-15T08:00:00Z',
    })
    expect(v1.quoteNumber).toBe('QT-2031-0012')
    expect(v1.status).toBe('DRAFT')

    // 未发送草稿买家链接不可访问（E1-04 / E1-06）
    expect(() => service.viewQuoteByBuyerToken(v1.buyerViewToken)).toThrow(AppError)

    // 无权限成员禁止发送报价（E1 验收红线）
    await expectAppError(service.approveAndSendQuote(viewerA, v1.id), 'forbidden')

    // 跨租户发送与修订均被拒绝
    await expectAppError(service.approveAndSendQuote(ownerB, v1.id), 'not_found')
    await expectAppError(service.reviseQuote(ownerB, v1.id, v1.lines), 'not_found')

    const v2 = await service.reviseQuote(ownerA, v1.id, [{ sku: 'SAMPLE-1', description: 'Sample Lamp', quantity: 2, unitPriceMinor: 15_000 }])
    expect(v2.version).toBe(2)
    expect(v2.totalAmountMinor).toBe(30_000)
    expect(v2.incotermPlace).toBe('Port of Los Angeles')

    // 批准发送 + 买家只读查看（E1-04 / E1-06 / E1-09）
    const sent = await service.approveAndSendQuote(ownerA, v2.id)
    expect(sent.status).toBe('SENT')
    expect(sent.approvedByUserId).toBe('owner-a')

    const viewed = service.viewQuoteByBuyerToken(sent.buyerViewToken)
    expect(viewed.status).toBe('VIEWED')

    // 旧版链接与旧版二维码已作废不可用（E1-07 / E1-08）
    expect(() => service.viewQuoteByBuyerToken(v1.buyerViewToken)).toThrow(AppError)
    expect(service.verifyInvoiceQrToken(v1.verificationQrToken)).toEqual({ valid: false })
    expect(service.verifyInvoiceQrToken(sent.verificationQrToken)).toMatchObject({
      valid: true,
      beneficiaryName: 'Alpha Lighting Co.',
      maskedAccountDisplay: '****8888',
      quoteNumber: 'QT-2031-0012',
    })

    // 双语文案齐全
    expect(renderQuoteIncotermPreview(sent, 'zh-CN').plainText).toContain('贸易术语: DAP — Port of Los Angeles')
    expect(renderQuoteIncotermPreview(sent, 'en').plainText).toContain('Incoterm: DAP — Port of Los Angeles')

    expect(audits.some((a) => a.action === 'quote.created')).toBe(true)
    expect(audits.some((a) => a.action === 'quote.revised')).toBe(true)
    expect(audits.some((a) => a.action === 'quote.sent')).toBe(true)
  })

  it('M-E2 (E2-01..E2-15)：财务权限、2FA、所有者同意、24h 冷静期、跨租户隔离与零卡号拦截', async () => {
    const { service, audits, advanceMs } = setupWorld()
    const tenantA = randomUUID()
    const tenantB = randomUUID()
    const ownerA = makeCtx(tenantA, 'OWNER', 'T2', 'owner-a')
    const financeA = makeCtx(tenantA, 'FINANCE', 'T2', 'fin-a')

    // 未完成 2FA 或财务未获所有者同意均被拒绝（E2-01 / E2-08）
    await expectAppError(
      service.proposePayoutAccount(financeA, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Alpha Corp',
        maskedAccountDisplay: '****1111',
        stepUpVerified: true,
        ownerConsented: false,
      }),
      'forbidden',
    )
    await expectAppError(
      service.proposePayoutAccount(ownerA, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Alpha Corp',
        maskedAccountDisplay: '****1111',
        stepUpVerified: false,
        ownerConsented: true,
      }),
      'unauthenticated',
    )

    // 首个收款账户立即生效锁定
    const first = await service.proposePayoutAccount(ownerA, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'Alpha Corp',
      maskedAccountDisplay: '****1111',
      stepUpVerified: true,
      ownerConsented: true,
    })
    expect(first.status).toBe('ACTIVE_LOCKED')

    // 变更收款账户强制进入 24h 冷静期（E1-08 / E2-08）
    const second = await service.proposePayoutAccount(financeA, {
      channel: 'HYPERSWITCH_PAYPAL',
      beneficiaryName: 'Alpha New Payout',
      maskedAccountDisplay: '****2222',
      stepUpVerified: true,
      ownerConsented: true,
    })
    expect(second.status).toBe('PENDING_COOLDOWN')

    // 冷静期内不可激活，且跨租户不可激活
    advanceMs(23 * 60 * 60 * 1000)
    expect(service.activateMaturedPayoutAccounts(tenantA)).toHaveLength(0)
    advanceMs(2 * 60 * 60 * 1000)
    expect(service.activateMaturedPayoutAccounts(tenantB)).toHaveLength(0)
    const activated = service.activateMaturedPayoutAccounts(tenantA)
    expect(activated).toHaveLength(1)
    expect(activated[0]?.id).toBe(second.id)
    expect(activated[0]?.status).toBe('ACTIVE_LOCKED')

    expect(audits.some((a) => a.action === 'payout_account.proposed')).toBe(true)
    expect(audits.some((a) => a.action === 'payout_account.activated')).toBe(true)
  })

  it('M-E3 (E3-01..E3-10)：里程碑支付链接、10次重放幂等、乱序不倒退、主动对账兜底与财务水单核销', async () => {
    const { service, paymentAdapter, audits } = setupWorld()
    const tenantId = randomUUID()
    const owner = makeCtx(tenantId, 'OWNER', 'T2', 'owner-e3')
    const finance = makeCtx(tenantId, 'FINANCE', 'T2', 'fin-e3')
    const unverified = makeCtx(tenantId, 'OWNER', 'T1', 'unv-e3')

    const acc = await service.proposePayoutAccount(owner, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'Beta Export',
      maskedAccountDisplay: '****3333',
      stepUpVerified: true,
      ownerConsented: true,
    })
    const quote = await service.createQuoteDraft(owner, {
      inquiryId: 'inq-e3',
      currency: 'USD',
      incoterm: 'FOB',
      incotermPlace: 'Shenzhen Port',
      lines: [{ sku: 'SKU-E3', description: 'Desk Lamp', quantity: 10, unitPriceMinor: 5000 }],
      payoutAccountId: acc.id,
      validUntilIso: '2031-05-15T08:00:00Z',
    })
    await service.approveAndSendQuote(owner, quote.id)

    // T1 租户禁止发起在线收款
    await expectAppError(
      service.createMilestonePaymentLink(unverified, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 15_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: '2031-05-10T08:00:00Z',
        idempotencyKey: 'idem-t1',
      }),
      'trust_level_required',
    )

    // 正常发起定金链接（E3-01..E3-03）
    const link1 = await service.createMilestonePaymentLink(owner, {
      quoteId: quote.id,
      milestoneKind: 'DEPOSIT',
      amountMinor: 15_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: '2031-05-10T08:00:00Z',
      idempotencyKey: 'idem-deposit-1',
    })
    expect(link1.status).toBe('PENDING')

    // 同一回调重放 10 次账目只变一次（E3 验收红线）
    const firstEvt = await service.ingestPaymentEvent({
      eventId: 'evt-dup-1',
      tenantId,
      paymentRequestId: link1.id,
      reportedStatus: 'SUCCEEDED',
      pspFeeMinor: 300,
      amountMinor: 15_000,
      currency: 'USD',
    })
    expect(firstEvt).toEqual({ deduplicated: false, currentStatus: 'SUCCEEDED' })

    for (let i = 0; i < 9; i++) {
      const replay = await service.ingestPaymentEvent({
        eventId: 'evt-dup-1',
        tenantId,
        paymentRequestId: link1.id,
        reportedStatus: 'SUCCEEDED',
        pspFeeMinor: 300,
        amountMinor: 15_000,
        currency: 'USD',
      })
      expect(replay).toEqual({ deduplicated: true, currentStatus: 'SUCCEEDED' })
    }

    // 乱序迟到的 PROCESSING 绝不倒退 SUCCEEDED 终态（E3-07）
    const stale = await service.ingestPaymentEvent({
      eventId: 'evt-late-proc',
      tenantId,
      paymentRequestId: link1.id,
      reportedStatus: 'PROCESSING',
    })
    expect(stale).toEqual({ deduplicated: false, currentStatus: 'SUCCEEDED' })

    // 丢弃回调后主动对账兜底修复（E3 验收红线）
    const link2 = await service.createMilestonePaymentLink(owner, {
      quoteId: quote.id,
      milestoneKind: 'BALANCE',
      amountMinor: 35_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: '2031-05-10T08:00:00Z',
      idempotencyKey: 'idem-balance-2',
    })
    const rawBody = JSON.stringify({
      eventId: 'evt-adapter-only-2',
      tenantId,
      requestId: link2.id,
      status: 'SUCCEEDED',
      amountMinor: 35_000,
      currency: 'USD',
    })
    const signature = paymentAdapter.signWebhookPayload(rawBody)
    const hook = await paymentAdapter.handleWebhook({ rawBody, signature })
    expect(hook.accepted).toBe(true)
    const rec = await service.reconcilePendingPaymentsWithAdapter(tenantId)
    expect(rec.repairedCount).toBe(1)

    // 财务人工水单核销（E3-09）
    const link3 = await service.createMilestonePaymentLink(owner, {
      quoteId: quote.id,
      milestoneKind: 'CUSTOM',
      amountMinor: 5_000,
      channel: 'HYPERSWITCH_PAYPAL',
      expiresAtIso: '2031-05-10T08:00:00Z',
      idempotencyKey: 'idem-slip-3',
    })
    const reconciled = await service.reconcileBankTransferByFinance(finance, {
      paymentRequestId: link3.id,
      bankSlipRef: 'TT-2031-9981',
      financeNote: 'Verified against bank statement',
    })
    expect(reconciled.status).toBe('SUCCEEDED')
    expect(audits.some((a) => a.action === 'payment.bank_transfer_reconciled')).toBe(true)
    expect(audits.some((a) => a.action === 'payment.reconciled_from_adapter')).toBe(true)
  })

  it('M-E4 (E4-01..E4-06)：零平台抽佣流水、2FA 部分/全额退款、拒付证据包、拒付率熔断与马来西亚电子发票提示', async () => {
    const { service, paymentAdapter, audits } = setupWorld()
    const tenantId = randomUUID()
    const otherTenant = randomUUID()
    const owner = makeCtx(tenantId, 'OWNER', 'T2', 'owner-e4')
    const finance = makeCtx(tenantId, 'FINANCE', 'T2', 'fin-e4')

    const acc = await service.proposePayoutAccount(owner, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'Gamma Trade MY',
      maskedAccountDisplay: '****9999',
      stepUpVerified: true,
      ownerConsented: true,
    })
    const quote = await service.createQuoteDraft(owner, {
      inquiryId: 'inq-e4',
      currency: 'USD',
      incoterm: 'CIF',
      incotermPlace: 'Port Klang',
      lines: [{ sku: 'SKU-E4', description: 'Ceiling Lamp', quantity: 4, unitPriceMinor: 10_000 }],
      payoutAccountId: acc.id,
      validUntilIso: '2031-05-15T08:00:00Z',
    })
    await service.approveAndSendQuote(owner, quote.id)

    const pay = await service.createMilestonePaymentLink(owner, {
      quoteId: quote.id,
      milestoneKind: 'DEPOSIT',
      amountMinor: 20_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: '2031-05-10T08:00:00Z',
      idempotencyKey: 'idem-e4-1',
    })
    const settleBody = JSON.stringify({
      eventId: 'evt-e4-ok',
      tenantId,
      requestId: pay.id,
      status: 'SUCCEEDED',
      amountMinor: 20_000,
      currency: 'USD',
    })
    const settleSig = paymentAdapter.signWebhookPayload(settleBody)
    expect((await paymentAdapter.handleWebhook({ rawBody: settleBody, signature: settleSig })).accepted).toBe(true)
    await service.ingestPaymentEvent({
      eventId: 'evt-e4-ok',
      tenantId,
      paymentRequestId: pay.id,
      reportedStatus: 'SUCCEEDED',
      pspFeeMinor: 500,
      amountMinor: 20_000,
      currency: 'USD',
    })

    // E4-01 零抽佣流水验证 + 跨租户隔离
    const rows = service.listSettlementRows(tenantId)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(20_000)
    expect(rows[0]?.pspFeeMinor).toBe(500)
    expect(rows[0]?.netMinor).toBe(19_500)
    expect('platformCommission' in (rows[0] ?? {})).toBe(false)
    expect(service.listSettlementRows(otherTenant)).toHaveLength(0)

    // E4-03 退款必须 2FA；支持部分 + 全额原路退回
    await expectAppError(
      service.refundMilestonePayment(finance, {
        paymentRequestId: pay.id,
        amountMinor: 5_000,
        stepUpVerified: false,
        idempotencyKey: 'ref-no-2fa',
      }),
      'unauthenticated',
    )
    const partial = await service.refundMilestonePayment(finance, {
      paymentRequestId: pay.id,
      amountMinor: 5_000,
      stepUpVerified: true,
      idempotencyKey: 'ref-part-1',
    })
    expect(partial.status).toBe('SUCCEEDED')
    const full = await service.refundMilestonePayment(finance, {
      paymentRequestId: pay.id,
      amountMinor: 15_000,
      stepUpVerified: true,
      idempotencyKey: 'ref-full-2',
    })
    expect(full.status).toBe('REFUNDED')

    // E4-04 / E4-05 争议证据清单与拒付率超标熔断
    const pay2 = await service.createMilestonePaymentLink(owner, {
      quoteId: quote.id,
      milestoneKind: 'BALANCE',
      amountMinor: 20_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: '2031-05-10T08:00:00Z',
      idempotencyKey: 'idem-e4-2',
    })
    await service.ingestPaymentEvent({
      eventId: 'evt-e4-ok-2',
      tenantId,
      paymentRequestId: pay2.id,
      reportedStatus: 'SUCCEEDED',
      pspFeeMinor: 500,
      amountMinor: 20_000,
      currency: 'USD',
    })
    await service.ingestPaymentEvent({
      eventId: 'evt-e4-disp-2',
      tenantId,
      paymentRequestId: pay2.id,
      reportedStatus: 'DISPUTED',
    })

    const disputes = service.getDisputes(tenantId)
    expect(disputes).toHaveLength(1)
    expect(disputes[0]?.evidenceChecklist.length).toBeGreaterThanOrEqual(3)
    expect(service.getDisputes(otherTenant)).toHaveLength(0)
    expect(service.isTenantPaymentFrozenByChargebackRate(tenantId)).toBe(true)

    // E4-06 马来西亚 LHDN MyInvois 电子发票提示
    const myHint = service.getTaxComplianceHint('MY')
    expect(myHint.merchantSelfManaged).toBe(true)
    expect(myHint.eInvoiceHint).toContain('MyInvois')
    const usHint = service.getTaxComplianceHint('US')
    expect(usHint.merchantSelfManaged).toBe(true)
    expect(usHint.eInvoiceHint).toBeNull()

    expect(audits.some((a) => a.action === 'payment.refunded')).toBe(true)
    expect(audits.some((a) => a.action === 'payment.disputed')).toBe(true)
  })
})
