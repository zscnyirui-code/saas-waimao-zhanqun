import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, Permission, Role, TenantContext, TrustLevel } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { IncotermCode, LockedPayoutAccount, QuoteLineItem, TradePaymentsService } from '../src/index.ts'
import { createTradePaymentsService } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-trade-payments-signing-secret'
const HOURS_24_MS = 24 * 60 * 60 * 1000
const TENANT_A = '11111111-1111-4111-8111-111111111111'
const TENANT_B = '22222222-2222-4222-8222-222222222222'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createHarness(opts?: { initialNowMs?: number; maxChargebackRateBps?: number }) {
  let currentNowMs = opts?.initialNowMs ?? Date.parse('2026-11-27T08:00:00.000Z')
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const audit = createTestAuditSink()

  const service: TradePaymentsService = createTradePaymentsService({
    paymentAdapter: suite.payment,
    audit,
    signingSecret: TEST_SIGNING_SECRET,
    now: () => new Date(currentNowMs),
    ...(opts?.maxChargebackRateBps !== undefined ? { maxChargebackRateBps: opts.maxChargebackRateBps } : {}),
  })

  const advanceMs = (ms: number) => {
    currentNowMs += ms
  }

  return {
    service,
    suite,
    audit,
    advanceMs,
    nowMs: () => currentNowMs,
    nowIso: () => new Date(currentNowMs).toISOString(),
  }
}

function makeCtx(overrides?: Partial<TenantContext>): TenantContext {
  const role: Role = overrides?.role ?? 'OWNER'
  const tenantId = overrides?.tenantId ?? TENANT_A
  return {
    tenantId,
    userId: overrides?.userId ?? `user-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    membershipId: overrides?.membershipId ?? `mem-${role.toLowerCase()}-${tenantId.slice(0, 4)}`,
    role,
    grants: overrides?.grants ?? [],
    trustLevel: overrides?.trustLevel ?? 'T2',
    locale: overrides?.locale ?? 'zh-CN',
    timeZone: overrides?.timeZone ?? 'Asia/Kuala_Lumpur',
    requestId: overrides?.requestId ?? 'req-trade-payments-test',
    ip: overrides?.ip ?? '203.0.113.20',
    country: overrides?.country ?? 'MY',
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

async function setupActivePayoutAccount(
  harness: ReturnType<typeof createHarness>,
  ctx: TenantContext,
  opts?: {
    channel?: LockedPayoutAccount['channel']
    beneficiaryName?: string
    maskedAccountDisplay?: string
  },
): Promise<LockedPayoutAccount> {
  const proposed = await harness.service.proposePayoutAccount(ctx, {
    channel: opts?.channel ?? 'BANK_BENEFICIARY',
    beneficiaryName: opts?.beneficiaryName ?? 'Lumina Lighting Sdn Bhd',
    maskedAccountDisplay: opts?.maskedAccountDisplay ?? 'HSBC-MY ****8842',
    stepUpVerified: true,
    ownerConsented: true,
  })
  if (proposed.status === 'ACTIVE_LOCKED') {
    return proposed
  }
  expect(proposed.status).toBe('PENDING_COOLDOWN')
  harness.advanceMs(HOURS_24_MS + 1_000)
  const activated = harness.service.activateMaturedPayoutAccounts(ctx.tenantId)
  const matched = activated.find((item) => item.id === proposed.id)
  expect(matched).toBeDefined()
  expect(matched?.status).toBe('ACTIVE_LOCKED')
  return matched as LockedPayoutAccount
}

async function createAndSendQuote(
  harness: ReturnType<typeof createHarness>,
  ctx: TenantContext,
  payoutAccountId: string,
  opts?: {
    inquiryId?: string
    currency?: string
    incoterm?: IncotermCode
    lines?: readonly QuoteLineItem[]
    validOffsetMs?: number
  },
) {
  const draft = await harness.service.createQuoteDraft(ctx, {
    inquiryId: opts?.inquiryId ?? 'inq-2026-001',
    currency: opts?.currency ?? 'USD',
    incoterm: opts?.incoterm ?? 'FOB',
    lines: opts?.lines ?? [{ sku: 'LED-HB-150', description: 'Industrial Highbay 150W', quantity: 10, unitPriceMinor: 12_500, sourceFactId: 'fact-led-150' }],
    payoutAccountId,
    validUntilIso: new Date(harness.nowMs() + (opts?.validOffsetMs ?? 7 * HOURS_24_MS)).toISOString(),
  })
  return harness.service.approveAndSendQuote(ctx, draft.id)
}

function resolveAdapterRequestId(harness: ReturnType<typeof createHarness>, tenantId: string, req: { id: string; checkoutUrl: string }): string {
  if (harness.suite.payment.getSession(tenantId, req.id)) {
    return req.id
  }
  const tail = req.checkoutUrl.split('/').pop() ?? ''
  return decodeURIComponent(tail)
}

async function completePaymentInAdapter(
  harness: ReturnType<typeof createHarness>,
  tenantId: string,
  req: { id: string; checkoutUrl: string; amountMinor: number; currency: string },
  eventId: string,
) {
  const adapterReqId = resolveAdapterRequestId(harness, tenantId, req)
  expect(harness.suite.payment.getSession(tenantId, adapterReqId)).not.toBeNull()
  // FIX-FRZ-06-AMT（所有者 2026-12-03 裁定）：SUCCEEDED 回调必须带与收款单一致的金额与币种
  const rawBody = JSON.stringify({
    eventId,
    tenantId,
    requestId: adapterReqId,
    status: 'SUCCEEDED',
    amountMinor: req.amountMinor,
    currency: req.currency,
  })
  const signature = harness.suite.payment.signWebhookPayload(rawBody)
  const webhookResult = await harness.suite.payment.handleWebhook({ rawBody, signature })
  expect(webhookResult.accepted).toBe(true)
  expect(webhookResult.nextStatus).toBe('SUCCEEDED')
  return adapterReqId
}

describe('@platform/trade-payments — E1/E2/E3/E4 贸易报价与收款验收套件', () => {
  describe('E1-08 / E2 防改号诈骗：收款账户权限、两步验证、24h 冷静期与二维码核验', () => {
    it('无 psp.manage 权限的角色（SALES / EDITOR / ADMIN / VIEWER）绑定或变更收款账户一律抛 forbidden', async () => {
      const harness = createHarness()
      const unauthorizedRoles: readonly Role[] = ['SALES', 'EDITOR', 'ADMIN', 'VIEWER']

      for (const role of unauthorizedRoles) {
        const actorCtx = makeCtx({ role, trustLevel: 'T2' })
        await expectAppError(
          () =>
            harness.service.proposePayoutAccount(actorCtx, {
              channel: 'AIRWALLEX_DIRECT',
              beneficiaryName: 'Unauthorized Attempt Ltd',
              maskedAccountDisplay: 'AWX ****1001',
              stepUpVerified: true,
              ownerConsented: true,
            }),
          'forbidden',
        )
      }
    })

    it('FINANCE 缺少 ownerConsented 抛 forbidden；OWNER 或 FINANCE 未完成 stepUpVerified 抛 unauthenticated', async () => {
      const harness = createHarness()
      const financeCtx = makeCtx({ role: 'FINANCE', trustLevel: 'T2' })
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })

      await expectAppError(
        () =>
          harness.service.proposePayoutAccount(financeCtx, {
            channel: 'BANK_BENEFICIARY',
            beneficiaryName: 'Pacific Export Sdn Bhd',
            maskedAccountDisplay: 'CIMB ****4321',
            stepUpVerified: true,
            ownerConsented: false,
          }),
        'forbidden',
      )

      await expectAppError(
        () =>
          harness.service.proposePayoutAccount(ownerCtx, {
            channel: 'BANK_BENEFICIARY',
            beneficiaryName: 'Pacific Export Sdn Bhd',
            maskedAccountDisplay: 'CIMB ****4321',
            stepUpVerified: false,
            ownerConsented: true,
          }),
        'unauthenticated',
      )

      await expectAppError(
        () =>
          harness.service.proposePayoutAccount(financeCtx, {
            channel: 'BANK_BENEFICIARY',
            beneficiaryName: 'Pacific Export Sdn Bhd',
            maskedAccountDisplay: 'CIMB ****4321',
            stepUpVerified: false,
            ownerConsented: true,
          }),
        'unauthenticated',
      )
    })

    it('已有活跃收款账户时新增或更换账户进入 24h PENDING_COOLDOWN，未满 24h 不可激活也不可用于开票，满 24h 后激活为 ACTIVE_LOCKED', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const financeCtx = makeCtx({ role: 'FINANCE', trustLevel: 'T2' })

      await setupActivePayoutAccount(harness, ownerCtx, {
        channel: 'BANK_BENEFICIARY',
        beneficiaryName: 'Original Verified Sdn Bhd',
        maskedAccountDisplay: 'MAYBANK ****1111',
      })

      const proposedAtMs = harness.nowMs()
      const replacement = await harness.service.proposePayoutAccount(financeCtx, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Updated Treasury Sdn Bhd',
        maskedAccountDisplay: 'AWX-SG ****9988',
        stepUpVerified: true,
        ownerConsented: true,
      })

      expect(replacement.status).toBe('PENDING_COOLDOWN')
      expect(Date.parse(replacement.activatesAtIso)).toBeGreaterThanOrEqual(proposedAtMs + HOURS_24_MS)

      await expectAppError(
        () =>
          harness.service.createQuoteDraft(ownerCtx, {
            inquiryId: 'inq-cooldown-block',
            currency: 'USD',
            incoterm: 'FOB',
            lines: [{ sku: 'SKU-1', description: 'Lamp', quantity: 2, unitPriceMinor: 5_000 }],
            payoutAccountId: replacement.id,
            validUntilIso: new Date(harness.nowMs() + HOURS_24_MS * 3).toISOString(),
          }),
        ['invalid_state', 'precondition_failed', 'validation_failed'],
      )

      // 23 小时 59 分后仍未满 24 小时
      harness.advanceMs(HOURS_24_MS - 60_000)
      const prematureActivated = harness.service.activateMaturedPayoutAccounts(TENANT_A)
      expect(prematureActivated.some((acc) => acc.id === replacement.id)).toBe(false)

      await expectAppError(
        () =>
          harness.service.createQuoteDraft(ownerCtx, {
            inquiryId: 'inq-cooldown-still-locked',
            currency: 'USD',
            incoterm: 'FOB',
            lines: [{ sku: 'SKU-1', description: 'Lamp', quantity: 2, unitPriceMinor: 5_000 }],
            payoutAccountId: replacement.id,
            validUntilIso: new Date(harness.nowMs() + HOURS_24_MS * 3).toISOString(),
          }),
        ['invalid_state', 'precondition_failed', 'validation_failed'],
      )

      // 跨租户激活隔离：Tenant B 不得激活 Tenant A 的账户
      expect(harness.service.activateMaturedPayoutAccounts(TENANT_B)).toEqual([])

      // 满 24 小时后再激活
      harness.advanceMs(120_000)
      const matured = harness.service.activateMaturedPayoutAccounts(TENANT_A)
      const activeReplacement = matured.find((acc) => acc.id === replacement.id)
      expect(activeReplacement).toBeDefined()
      expect(activeReplacement?.status).toBe('ACTIVE_LOCKED')

      const draft = await harness.service.createQuoteDraft(ownerCtx, {
        inquiryId: 'inq-after-cooldown',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'SKU-1', description: 'Lamp', quantity: 2, unitPriceMinor: 5_000 }],
        payoutAccountId: replacement.id,
        validUntilIso: new Date(harness.nowMs() + HOURS_24_MS * 3).toISOString(),
      })
      expect(draft.payoutAccountId).toBe(replacement.id)
      expect(harness.audit.entries.some((entry) => entry.tenantId === TENANT_A)).toBe(true)
    })

    it('形式发票 verificationQrToken 经 verifyInvoiceQrToken 返回真实收款户名、掩码账号与单号，篡改 token 返回 valid: false', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const account = await setupActivePayoutAccount(harness, ownerCtx, {
        channel: 'BANK_BENEFICIARY',
        beneficiaryName: 'Malacca Precision Tech Sdn Bhd',
        maskedAccountDisplay: 'OCBC-MY ****7731',
      })

      const sentQuote = await createAndSendQuote(harness, ownerCtx, account.id)
      expect(sentQuote.verificationQrToken.length).toBeGreaterThan(10)

      const verified = harness.service.verifyInvoiceQrToken(sentQuote.verificationQrToken)
      expect(verified.valid).toBe(true)
      expect(verified.beneficiaryName).toBe('Malacca Precision Tech Sdn Bhd')
      expect(verified.maskedAccountDisplay).toBe('OCBC-MY ****7731')
      expect(verified.quoteNumber).toBe(sentQuote.quoteNumber)

      const lastChar = sentQuote.verificationQrToken.slice(-1)
      const flippedChar = lastChar === 'a' ? 'b' : 'a'
      const tamperedToken = sentQuote.verificationQrToken.slice(0, -1) + flippedChar

      expect(harness.service.verifyInvoiceQrToken(tamperedToken)).toEqual({ valid: false })
      expect(harness.service.verifyInvoiceQrToken('test-forged-qr-token')).toEqual({ valid: false })
      expect(harness.service.verifyInvoiceQrToken('')).toEqual({ valid: false })
    })
  })

  describe('E1 报价单草稿、整数汇总、贸易术语税责与人工批准/修订作废', () => {
    it('连续单号（QT-2026-0001/0002 且租户独立）、整数最小单位精确汇总及 Incoterm 税责提示（不代算进口税）', async () => {
      const harness = createHarness()
      const ownerA = makeCtx({ tenantId: TENANT_A, role: 'OWNER' })
      const ownerB = makeCtx({ tenantId: TENANT_B, role: 'OWNER' })
      const acctA = await setupActivePayoutAccount(harness, ownerA)
      const acctB = await setupActivePayoutAccount(harness, ownerB, {
        beneficiaryName: 'Singapore Optical Pte Ltd',
        maskedAccountDisplay: 'DBS-SG ****2200',
      })

      const q1 = await harness.service.createQuoteDraft(ownerA, {
        inquiryId: 'inq-a-1',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [
          { sku: 'SOLAR-10', description: 'Solar Street Light', quantity: 3, unitPriceMinor: 1_999, sourceFactId: 'fact-1' },
          { sku: 'POLE-06', description: '6m Galvanized Pole', quantity: 2, unitPriceMinor: 455, sourceFactId: 'fact-2' },
        ],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 5 * HOURS_24_MS).toISOString(),
      })

      const q2 = await harness.service.createQuoteDraft(ownerA, {
        inquiryId: 'inq-a-2',
        currency: 'USD',
        incoterm: 'DDP',
        lines: [{ sku: 'SOLAR-20', description: 'Floodlight', quantity: 5, unitPriceMinor: 2_500 }],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 5 * HOURS_24_MS).toISOString(),
      })

      const qB1 = await harness.service.createQuoteDraft(ownerB, {
        inquiryId: 'inq-b-1',
        currency: 'SGD',
        incoterm: 'CIF',
        lines: [{ sku: 'LENS-01', description: 'Optical Lens', quantity: 4, unitPriceMinor: 1_250 }],
        payoutAccountId: acctB.id,
        validUntilIso: new Date(harness.nowMs() + 5 * HOURS_24_MS).toISOString(),
      })

      expect(q1.quoteNumber).toBe('QT-2026-0001')
      expect(q2.quoteNumber).toBe('QT-2026-0002')
      expect(qB1.quoteNumber).toBe('QT-2026-0001')

      // 3 * 1999 + 2 * 455 = 6907，无浮点精度误差，且 E1-11 不自动加进口税
      expect(q1.totalAmountMinor).toBe(6_907)
      expect(q2.totalAmountMinor).toBe(12_500)
      expect(q1.status).toBe('DRAFT')
      expect(q1.approvedByUserId).toBeNull()

      expect(q1.taxResponsibilityHint.length).toBeGreaterThan(0)
      expect(q2.taxResponsibilityHint.length).toBeGreaterThan(0)
      expect(q1.taxResponsibilityHint).not.toBe(q2.taxResponsibilityHint)

      for (const term of ['EXW', 'DAP'] as const) {
        const extra = await harness.service.createQuoteDraft(ownerA, {
          inquiryId: `inq-${term}`,
          currency: 'USD',
          incoterm: term,
          lines: [{ sku: 'SKU-T', description: 'Unit', quantity: 1, unitPriceMinor: 1_000 }],
          payoutAccountId: acctA.id,
          validUntilIso: new Date(harness.nowMs() + 5 * HOURS_24_MS).toISOString(),
        })
        expect(extra.taxResponsibilityHint.length).toBeGreaterThan(0)
        expect(extra.totalAmountMinor).toBe(1_000)
      }
    })

    it('权限与输入校验：EDITOR/VIEWER 不可创建报价；非整数金额或跨租户收款账户一律拦截', async () => {
      const harness = createHarness()
      const ownerA = makeCtx({ tenantId: TENANT_A, role: 'OWNER' })
      const ownerB = makeCtx({ tenantId: TENANT_B, role: 'OWNER' })
      const acctA = await setupActivePayoutAccount(harness, ownerA)

      for (const role of ['EDITOR', 'VIEWER'] as const) {
        await expectAppError(
          () =>
            harness.service.createQuoteDraft(makeCtx({ tenantId: TENANT_A, role }), {
              inquiryId: 'inq-rbac',
              currency: 'USD',
              incoterm: 'EXW',
              lines: [{ sku: 'SKU-1', description: 'Item', quantity: 1, unitPriceMinor: 1_000 }],
              payoutAccountId: acctA.id,
              validUntilIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
            }),
          'forbidden',
        )
      }

      // 浮点小数单价必须被拒
      await expectAppError(
        () =>
          harness.service.createQuoteDraft(ownerA, {
            inquiryId: 'inq-float',
            currency: 'USD',
            incoterm: 'FOB',
            lines: [{ sku: 'SKU-FLOAT', description: 'Float Price', quantity: 1, unitPriceMinor: 19.99 }],
            payoutAccountId: acctA.id,
            validUntilIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
          }),
        ['invalid_input', 'validation_failed'],
      )

      // Tenant B 不得使用 Tenant A 的收款账户
      await expectAppError(
        () =>
          harness.service.createQuoteDraft(ownerB, {
            inquiryId: 'inq-cross-acct',
            currency: 'USD',
            incoterm: 'FOB',
            lines: [{ sku: 'SKU-X', description: 'Cross', quantity: 1, unitPriceMinor: 1_000 }],
            payoutAccountId: acctA.id,
            validUntilIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
          }),
        ['not_found', 'forbidden'],
      )
    })

    it('E1 验收硬指标：无 quote.send 权限角色（未授权 SALES/EDITOR/FINANCE）调用 approveAndSendQuote 抛 forbidden；获授权者批准后变 SENT 并记录 approvedByUserId', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ tenantId: TENANT_A, role: 'OWNER', userId: 'user-owner-a' })
      const adminCtx = makeCtx({ tenantId: TENANT_A, role: 'ADMIN', userId: 'user-admin-a' })
      const salesNoGrantCtx = makeCtx({ tenantId: TENANT_A, role: 'SALES', userId: 'user-sales-no-grant', grants: [] })
      const salesGrantedCtx = makeCtx({
        tenantId: TENANT_A,
        role: 'SALES',
        userId: 'user-sales-granted',
        grants: ['quote.send'] satisfies readonly Permission[],
      })
      const editorCtx = makeCtx({ tenantId: TENANT_A, role: 'EDITOR', userId: 'user-editor-a' })
      const financeCtx = makeCtx({ tenantId: TENANT_A, role: 'FINANCE', userId: 'user-finance-a' })
      const ownerOtherTenant = makeCtx({ tenantId: TENANT_B, role: 'OWNER', userId: 'user-owner-b' })

      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const draft1 = await harness.service.createQuoteDraft(salesNoGrantCtx, {
        inquiryId: 'inq-send-1',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'VALVE-01', description: 'Brass Valve', quantity: 100, unitPriceMinor: 850 }],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 3 * HOURS_24_MS).toISOString(),
      })

      for (const deniedCtx of [salesNoGrantCtx, editorCtx, financeCtx]) {
        await expectAppError(() => harness.service.approveAndSendQuote(deniedCtx, draft1.id), 'forbidden')
      }

      // 跨租户不可批准
      await expectAppError(() => harness.service.approveAndSendQuote(ownerOtherTenant, draft1.id), ['not_found', 'forbidden'])

      // 获 quote.send 单独授权的 SALES 批准成功
      const sentByGrantedSales = await harness.service.approveAndSendQuote(salesGrantedCtx, draft1.id)
      expect(sentByGrantedSales.status).toBe('SENT')
      expect(sentByGrantedSales.approvedByUserId).toBe('user-sales-granted')

      // ADMIN 批准第二份草稿同样成功
      const draft2 = await harness.service.createQuoteDraft(salesNoGrantCtx, {
        inquiryId: 'inq-send-2',
        currency: 'USD',
        incoterm: 'CIF',
        lines: [{ sku: 'VALVE-02', description: 'Steel Valve', quantity: 50, unitPriceMinor: 1_200 }],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 3 * HOURS_24_MS).toISOString(),
      })
      const sentByAdmin = await harness.service.approveAndSendQuote(adminCtx, draft2.id)
      expect(sentByAdmin.status).toBe('SENT')
      expect(sentByAdmin.approvedByUserId).toBe('user-admin-a')
    })

    it('E1 验收硬指标：reviseQuote 生成 v2 后旧版 v1 自动置为 SUPERSEDED，旧版 buyerViewToken 访问立即抛 AppError(invalid_state)', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const v1 = await createAndSendQuote(harness, ownerCtx, acctA.id, {
        lines: [{ sku: 'PUMP-01', description: 'Centrifugal Pump', quantity: 4, unitPriceMinor: 25_000 }],
      })

      const buyerViewV1 = harness.service.viewQuoteByBuyerToken(v1.buyerViewToken)
      expect(buyerViewV1.version).toBe(1)
      expect(buyerViewV1.totalAmountMinor).toBe(100_000)

      const v2 = await harness.service.reviseQuote(ownerCtx, v1.id, [
        { sku: 'PUMP-01', description: 'Centrifugal Pump (Revised)', quantity: 5, unitPriceMinor: 24_000 },
      ])

      expect(v2.version).toBe(2)
      expect(v2.quoteNumber).toBe(v1.quoteNumber)
      expect(v2.totalAmountMinor).toBe(120_000)
      expect(v2.buyerViewToken).not.toBe(v1.buyerViewToken)

      // 旧版 v1 已作废为 SUPERSEDED，用旧版 buyerViewToken 访问立即抛 invalid_state
      await expectAppError(() => harness.service.viewQuoteByBuyerToken(v1.buyerViewToken), 'invalid_state')
      // 旧版 v1 不可再次修订或发送
      await expectAppError(
        () => harness.service.reviseQuote(ownerCtx, v1.id, [{ sku: 'PUMP-01', description: 'X', quantity: 1, unitPriceMinor: 100 }]),
        ['invalid_state', 'invalid_transition'],
      )
      await expectAppError(() => harness.service.approveAndSendQuote(ownerCtx, v1.id), ['invalid_state', 'invalid_transition'])

      const sentV2 = v2.status === 'DRAFT' ? await harness.service.approveAndSendQuote(ownerCtx, v2.id) : v2
      const buyerViewV2 = harness.service.viewQuoteByBuyerToken(sentV2.buyerViewToken)
      expect(buyerViewV2.version).toBe(2)
      expect(buyerViewV2.totalAmountMinor).toBe(120_000)
    })

    it('E1 验收硬指标：未发送草稿不可被买家查看；超过 validUntilIso 过期后用 buyerViewToken 访问抛 AppError(invalid_state)', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)

      const draft = await harness.service.createQuoteDraft(ownerCtx, {
        inquiryId: 'inq-exp-1',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'FAN-10', description: 'Exhaust Fan', quantity: 10, unitPriceMinor: 3_000 }],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 2 * 60 * 60 * 1000).toISOString(),
      })

      await expectAppError(() => harness.service.viewQuoteByBuyerToken(draft.buyerViewToken), ['invalid_state', 'not_found'])

      const sent = await harness.service.approveAndSendQuote(ownerCtx, draft.id)
      // 有效期内可正常查看
      harness.advanceMs(60 * 60 * 1000)
      expect(harness.service.viewQuoteByBuyerToken(sent.buyerViewToken).quoteNumber).toBe(sent.quoteNumber)

      // 超过 validUntilIso 之后立即拦截
      harness.advanceMs(2 * 60 * 60 * 1000)
      await expectAppError(() => harness.service.viewQuoteByBuyerToken(sent.buyerViewToken), 'invalid_state')
    })
  })

  describe('E3 里程碑托管支付链接、零卡号守卫、风控、回调幂等/乱序、主动对账与水单核销', () => {
    it('A4-04 信任等级与角色权限守卫：T0/T1 租户创建收款链接抛 trust_level_required；T2 无权限角色抛 forbidden；不可对 DRAFT 或跨租户报价创建', async () => {
      const harness = createHarness()
      const ownerT2 = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerT2)
      const sentQuote = await createAndSendQuote(harness, ownerT2, acctA.id)

      const draftQuote = await harness.service.createQuoteDraft(ownerT2, {
        inquiryId: 'inq-draft-only',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'SKU-D', description: 'Draft Item', quantity: 1, unitPriceMinor: 5_000 }],
        payoutAccountId: acctA.id,
        validUntilIso: new Date(harness.nowMs() + 3 * HOURS_24_MS).toISOString(),
      })

      for (const trustLevel of ['T0', 'T1'] as readonly TrustLevel[]) {
        await expectAppError(
          () =>
            harness.service.createMilestonePaymentLink(makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel }), {
              quoteId: sentQuote.id,
              milestoneKind: 'DEPOSIT',
              amountMinor: 50_000,
              channel: 'AIRWALLEX_DIRECT',
              expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
              idempotencyKey: `idem-trust-${trustLevel}`,
            }),
          'trust_level_required',
        )
      }

      for (const role of ['EDITOR', 'VIEWER'] as const) {
        await expectAppError(
          () =>
            harness.service.createMilestonePaymentLink(makeCtx({ tenantId: TENANT_A, role, trustLevel: 'T2' }), {
              quoteId: sentQuote.id,
              milestoneKind: 'DEPOSIT',
              amountMinor: 50_000,
              channel: 'AIRWALLEX_DIRECT',
              expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
              idempotencyKey: `idem-role-${role}`,
            }),
          'forbidden',
        )
      }

      // 草稿报价不能直接发起收款
      await expectAppError(
        () =>
          harness.service.createMilestonePaymentLink(ownerT2, {
            quoteId: draftQuote.id,
            milestoneKind: 'SAMPLE',
            amountMinor: 5_000,
            channel: 'HYPERSWITCH_PAYPAL',
            expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
            idempotencyKey: 'idem-draft-quote',
          }),
        ['invalid_state', 'precondition_failed'],
      )

      // 跨租户报价隔离
      await expectAppError(
        () =>
          harness.service.createMilestonePaymentLink(makeCtx({ tenantId: TENANT_B, role: 'OWNER', trustLevel: 'T2' }), {
            quoteId: sentQuote.id,
            milestoneKind: 'DEPOSIT',
            amountMinor: 50_000,
            channel: 'AIRWALLEX_DIRECT',
            expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
            idempotencyKey: 'idem-cross-tenant-quote',
          }),
        ['not_found', 'forbidden'],
      )
    })

    it('原则四 零卡号守卫：extraPayload 含卡号字段（cardNumber/pan/cvv）或 16 位 Luhn 疑似卡号一律抛 validation_failed', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const sentQuote = await createAndSendQuote(harness, ownerCtx, acctA.id)

      const forbiddenPayloads: Record<string, unknown>[] = [
        { cardNumber: '4111111111111111' },
        { pan: '5500000000000004' },
        { cvv: '789' },
        { expiryMonth: '12', expiryYear: '2029' },
        { buyerMeta: { note: 'pay via 4111-1111-1111-1111' } },
      ]

      for (let i = 0; i < forbiddenPayloads.length; i += 1) {
        await expectAppError(
          () =>
            harness.service.createMilestonePaymentLink(ownerCtx, {
              quoteId: sentQuote.id,
              milestoneKind: 'DEPOSIT',
              amountMinor: 25_000,
              channel: 'AIRWALLEX_DIRECT',
              expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
              idempotencyKey: `idem-card-blocked-${i}`,
              extraPayload: forbiddenPayloads[i],
            }),
          'validation_failed',
        )
      }
    })

    it('E3-05 额度与风控人工复核：常规金额无需复核，单笔超大额触发 requiresManualRiskReview: true', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)

      const bigQuote = await createAndSendQuote(harness, ownerCtx, acctA.id, {
        lines: [{ sku: 'LINE-CNC', description: 'CNC Production Line', quantity: 100, unitPriceMinor: 600_000 }],
      })

      const normalPay = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: bigQuote.id,
        milestoneKind: 'SAMPLE',
        amountMinor: 50_000,
        channel: 'HYPERSWITCH_PAYPAL',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-normal-sample',
      })
      expect(normalPay.requiresManualRiskReview).toBe(false)
      expect(normalPay.status).toBe('PENDING')
      expect(normalPay.checkoutUrl).toMatch(/^https:\/\//)

      const hugePay = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: bigQuote.id,
        milestoneKind: 'BALANCE',
        amountMinor: 50_000_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-huge-balance',
      })
      expect(hugePay.requiresManualRiskReview).toBe(true)
    })

    it('E3 验收硬指标：同一 SUCCEEDED 事件 eventId 连续重放 10 次，仅首次入账（后 9 次 deduplicated: true）且结算流水只有 1 条', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id, {
        lines: [{ sku: 'MOTOR-1', description: 'Servo Motor', quantity: 10, unitPriceMinor: 25_000 }],
      })

      const payReq = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 250_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-replay-10x',
      })

      const first = await harness.service.ingestPaymentEvent({
        eventId: 'evt-succeed-replay-001',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 250_000,
        currency: 'USD',
        pspFeeMinor: 7_500,
      })
      expect(first.deduplicated).toBe(false)
      expect(first.currentStatus).toBe('SUCCEEDED')

      for (let i = 2; i <= 10; i += 1) {
        const replay = await harness.service.ingestPaymentEvent({
          eventId: 'evt-succeed-replay-001',
          tenantId: TENANT_A,
          paymentRequestId: payReq.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 250_000,
          currency: 'USD',
          pspFeeMinor: 7_500,
        })
        expect(replay.deduplicated).toBe(true)
        expect(replay.currentStatus).toBe('SUCCEEDED')
      }

      const rows = harness.service.listSettlementRows(TENANT_A).filter((r) => r.paymentRequestId === payReq.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.grossMinor).toBe(250_000)
      expect(rows[0]?.pspFeeMinor).toBe(7_500)
      expect(rows[0]?.netMinor).toBe(242_500)
    })

    it('E3-07 乱序回调容忍：先收到 SUCCEEDED 终态后，晚到的 PROCESSING 与 FAILED 事件绝不倒退状态', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id)

      const payReq = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 80_000,
        channel: 'HYPERSWITCH_PAYPAL',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-out-of-order',
      })

      const succeedRes = await harness.service.ingestPaymentEvent({
        eventId: 'evt-ooo-1-succeeded',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 80_000,
        currency: 'USD',
        pspFeeMinor: 2_400,
      })
      expect(succeedRes.currentStatus).toBe('SUCCEEDED')

      const lateProcessing = await harness.service.ingestPaymentEvent({
        eventId: 'evt-ooo-2-late-processing',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'PROCESSING',
      })
      expect(lateProcessing.currentStatus).toBe('SUCCEEDED')

      const lateFailed = await harness.service.ingestPaymentEvent({
        eventId: 'evt-ooo-3-late-failed',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'FAILED',
      })
      expect(lateFailed.currentStatus).toBe('SUCCEEDED')

      const rows = harness.service.listSettlementRows(TENANT_A).filter((r) => r.paymentRequestId === payReq.id)
      expect(rows).toHaveLength(1)
    })

    it('E3 验收硬指标：丢弃 Webhook 回调后，reconcilePendingPaymentsWithAdapter 主动拉取适配器状态补齐 SUCCEEDED 与结算流水（repairedCount: 1）', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id)

      const payReq = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 60_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-dropped-webhook',
      })

      // 仅在底层支付适配器完成支付，故意不调 service.ingestPaymentEvent（模拟回调丢失）
      await completePaymentInAdapter(harness, TENANT_A, payReq, 'evt-adapter-only-001')
      expect(harness.service.listSettlementRows(TENANT_A)).toHaveLength(0)

      // 跨租户对账不得修复 Tenant A 的单据
      const reconB = await harness.service.reconcilePendingPaymentsWithAdapter(TENANT_B)
      expect(reconB.repairedCount).toBe(0)

      const reconA = await harness.service.reconcilePendingPaymentsWithAdapter(TENANT_A)
      expect(reconA.repairedCount).toBe(1)

      const rows = harness.service.listSettlementRows(TENANT_A).filter((r) => r.paymentRequestId === payReq.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.grossMinor).toBe(60_000)
      expect(rows[0]?.netMinor).toBe((rows[0]?.grossMinor ?? 0) - (rows[0]?.pspFeeMinor ?? 0))

      // 重复主动对账幂等，不重复记账
      const reconSecond = await harness.service.reconcilePendingPaymentsWithAdapter(TENANT_A)
      expect(reconSecond.repairedCount).toBe(0)
      expect(harness.service.listSettlementRows(TENANT_A).filter((r) => r.paymentRequestId === payReq.id)).toHaveLength(1)
    })

    it('E3-09 银行转账核销：非财务/所有者角色或空备注被拒；FINANCE/OWNER 填水单号与备注核销成功并写审计日志', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const financeCtx = makeCtx({ tenantId: TENANT_A, role: 'FINANCE', userId: 'user-finance-reconcile', trustLevel: 'T2' })
      const financeOtherTenant = makeCtx({ tenantId: TENANT_B, role: 'FINANCE', trustLevel: 'T2' })

      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id)

      const pendingReq = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 45_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-bank-reconcile-1',
      })

      for (const role of ['ADMIN', 'SALES', 'EDITOR', 'VIEWER'] as const) {
        await expectAppError(
          () =>
            harness.service.reconcileBankTransferByFinance(makeCtx({ tenantId: TENANT_A, role, trustLevel: 'T2' }), {
              paymentRequestId: pendingReq.id,
              bankSlipRef: 'SLIP-001',
              financeNote: 'Matched incoming transfer',
            }),
          'forbidden',
        )
      }

      await expectAppError(
        () =>
          harness.service.reconcileBankTransferByFinance(financeCtx, {
            paymentRequestId: pendingReq.id,
            bankSlipRef: 'SLIP-001',
            financeNote: '   ',
          }),
        ['invalid_input', 'validation_failed'],
      )

      await expectAppError(
        () =>
          harness.service.reconcileBankTransferByFinance(financeOtherTenant, {
            paymentRequestId: pendingReq.id,
            bankSlipRef: 'SLIP-001',
            financeNote: 'Cross-tenant hijack',
          }),
        ['not_found', 'forbidden'],
      )

      const auditCountBefore = harness.audit.entries.length
      const reconciled = await harness.service.reconcileBankTransferByFinance(financeCtx, {
        paymentRequestId: pendingReq.id,
        bankSlipRef: 'SLIP-HSBC-20261127-88',
        financeNote: 'Verified HSBC MY wire USD 450.00 ref QT-2026-0001',
      })

      expect(reconciled.id).toBe(pendingReq.id)
      expect(reconciled.status).toBe('SUCCEEDED')
      expect(harness.audit.entries.length).toBeGreaterThan(auditCountBefore)
      expect(harness.audit.entries.slice(auditCountBefore).some((entry) => entry.tenantId === TENANT_A && entry.actor.id === 'user-finance-reconcile')).toBe(
        true,
      )

      // 已成功收款单不可重复核销
      await expectAppError(
        () =>
          harness.service.reconcileBankTransferByFinance(financeCtx, {
            paymentRequestId: pendingReq.id,
            bankSlipRef: 'SLIP-HSBC-20261127-89',
            financeNote: 'Duplicate reconciliation attempt',
          }),
        ['invalid_state', 'invalid_transition'],
      )
    })
  })

  describe('E4 零抽佣流水、财务+2FA 原路退款、拒付争议证据、拒付率熔断与税务提示', () => {
    it('E4-01 决策 94 零平台抽佣流水：不同渠道逐笔满足 netMinor === grossMinor - pspFeeMinor，无佣金字段且跨租户隔离', async () => {
      const harness = createHarness()
      const ownerA = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const ownerB = makeCtx({ tenantId: TENANT_B, role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerA)
      const acctB = await setupActivePayoutAccount(harness, ownerB, {
        beneficiaryName: 'Tenant B Export Pte Ltd',
        maskedAccountDisplay: 'UOB-SG ****5555',
      })

      const quoteA = await createAndSendQuote(harness, ownerA, acctA.id, {
        lines: [{ sku: 'ITEM-A', description: 'Item A', quantity: 10, unitPriceMinor: 10_000 }],
      })
      const quoteB = await createAndSendQuote(harness, ownerB, acctB.id, {
        lines: [{ sku: 'ITEM-B', description: 'Item B', quantity: 5, unitPriceMinor: 8_000 }],
      })

      const paypalReq = await harness.service.createMilestonePaymentLink(ownerA, {
        quoteId: quoteA.id,
        milestoneKind: 'SAMPLE',
        amountMinor: 30_000,
        channel: 'HYPERSWITCH_PAYPAL',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-ledger-paypal',
      })
      const awxReq = await harness.service.createMilestonePaymentLink(ownerA, {
        quoteId: quoteA.id,
        milestoneKind: 'BALANCE',
        amountMinor: 70_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-ledger-awx',
      })
      const bReq = await harness.service.createMilestonePaymentLink(ownerB, {
        quoteId: quoteB.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 40_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-ledger-b',
      })

      await harness.service.ingestPaymentEvent({
        eventId: 'evt-ledger-pp',
        tenantId: TENANT_A,
        paymentRequestId: paypalReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 30_000,
        currency: 'USD',
        pspFeeMinor: 1_320,
      })
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-ledger-awx',
        tenantId: TENANT_A,
        paymentRequestId: awxReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 70_000,
        currency: 'USD',
        pspFeeMinor: 2_100,
      })
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-ledger-b',
        tenantId: TENANT_B,
        paymentRequestId: bReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 40_000,
        currency: 'USD',
        pspFeeMinor: 1_200,
      })

      const rowsA = harness.service.listSettlementRows(TENANT_A)
      const rowsB = harness.service.listSettlementRows(TENANT_B)
      expect(rowsA).toHaveLength(2)
      expect(rowsB).toHaveLength(1)

      for (const row of [...rowsA, ...rowsB]) {
        expect(row.netMinor).toBe(row.grossMinor - row.pspFeeMinor)
        expect('platformCommission' in row).toBe(false)
        expect('commissionMinor' in row).toBe(false)
      }
      expect(rowsA.find((r) => r.paymentRequestId === paypalReq.id)?.netMinor).toBe(28_680)
      expect(rowsA.find((r) => r.paymentRequestId === awxReq.id)?.netMinor).toBe(67_900)
      expect(rowsB[0]?.tenantId).toBe(TENANT_B)
    })

    it('E4-03 原路退款：需 refund.create 权限与 stepUpVerified，支持部分退款与全额退款并拦截超额、未付款与跨租户退款', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const financeCtx = makeCtx({ tenantId: TENANT_A, role: 'FINANCE', userId: 'user-finance-refund', trustLevel: 'T2' })
      const otherTenantOwner = makeCtx({ tenantId: TENANT_B, role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id, {
        lines: [{ sku: 'RACK-01', description: 'Server Rack', quantity: 3, unitPriceMinor: 100_000 }],
      })

      const payPartial = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 100_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-pay-for-partial-refund',
      })
      const payFull = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'BALANCE',
        amountMinor: 100_000,
        channel: 'HYPERSWITCH_PAYPAL',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-pay-for-full-refund',
      })
      const payPending = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'CUSTOM',
        amountMinor: 50_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-pay-still-pending',
      })

      await completePaymentInAdapter(harness, TENANT_A, payPartial, 'evt-adp-partial')
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-svc-partial',
        tenantId: TENANT_A,
        paymentRequestId: payPartial.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 100_000,
        currency: 'USD',
        pspFeeMinor: 2_900,
      })

      const fullAdapterId = await completePaymentInAdapter(harness, TENANT_A, payFull, 'evt-adp-full')
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-svc-full',
        tenantId: TENANT_A,
        paymentRequestId: payFull.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 100_000,
        currency: 'USD',
        pspFeeMinor: 3_400,
      })

      // 无 refund.create 权限的角色一律抛 forbidden
      for (const role of ['ADMIN', 'SALES', 'EDITOR', 'VIEWER'] as const) {
        await expectAppError(
          () =>
            harness.service.refundMilestonePayment(makeCtx({ tenantId: TENANT_A, role, trustLevel: 'T2' }), {
              paymentRequestId: payPartial.id,
              amountMinor: 10_000,
              stepUpVerified: true,
              idempotencyKey: `idem-ref-rbac-${role}`,
            }),
          'forbidden',
        )
      }

      // 缺 stepUpVerified 抛 unauthenticated
      await expectAppError(
        () =>
          harness.service.refundMilestonePayment(financeCtx, {
            paymentRequestId: payPartial.id,
            amountMinor: 10_000,
            stepUpVerified: false,
            idempotencyKey: 'idem-ref-no-mfa',
          }),
        'unauthenticated',
      )

      // 待付款或超额退款被拒
      await expectAppError(
        () =>
          harness.service.refundMilestonePayment(financeCtx, {
            paymentRequestId: payPending.id,
            amountMinor: 10_000,
            stepUpVerified: true,
            idempotencyKey: 'idem-ref-pending',
          }),
        ['invalid_state', 'invalid_transition'],
      )
      await expectAppError(
        () =>
          harness.service.refundMilestonePayment(financeCtx, {
            paymentRequestId: payPartial.id,
            amountMinor: 100_001,
            stepUpVerified: true,
            idempotencyKey: 'idem-ref-excess',
          }),
        ['validation_failed', 'invalid_input'],
      )

      // 跨租户退款拦截
      await expectAppError(
        () =>
          harness.service.refundMilestonePayment(otherTenantOwner, {
            paymentRequestId: payPartial.id,
            amountMinor: 10_000,
            stepUpVerified: true,
            idempotencyKey: 'idem-ref-cross-tenant',
          }),
        ['not_found', 'forbidden'],
      )

      // 部分原路退款
      const partialRes = await harness.service.refundMilestonePayment(financeCtx, {
        paymentRequestId: payPartial.id,
        amountMinor: 40_000,
        stepUpVerified: true,
        idempotencyKey: 'idem-ref-partial-40k',
      })
      expect(['SUCCEEDED', 'REFUNDED']).toContain(partialRes.status)

      // 超过剩余可退额度被拒
      await expectAppError(
        () =>
          harness.service.refundMilestonePayment(financeCtx, {
            paymentRequestId: payPartial.id,
            amountMinor: 70_000,
            stepUpVerified: true,
            idempotencyKey: 'idem-ref-partial-over',
          }),
        ['validation_failed', 'invalid_state', 'invalid_transition'],
      )

      // 全额原路退款
      const fullRes = await harness.service.refundMilestonePayment(ownerCtx, {
        paymentRequestId: payFull.id,
        amountMinor: 100_000,
        stepUpVerified: true,
        idempotencyKey: 'idem-ref-full-100k',
      })
      expect(fullRes.status).toBe('REFUNDED')
      expect(harness.suite.payment.getSession(TENANT_A, fullAdapterId)?.status).toBe('REFUNDED')
    })

    it('E4-04 拒付争议：DISPUTED 事件自动生成含形式发票、沟通记录、物流签收的证据清单与截止时间', async () => {
      const harness = createHarness()
      const ownerCtx = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerCtx)
      const quote = await createAndSendQuote(harness, ownerCtx, acctA.id)

      const payReq = await harness.service.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'BALANCE',
        amountMinor: 90_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-dispute-evidence',
      })

      await harness.service.ingestPaymentEvent({
        eventId: 'evt-disp-paid',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'SUCCEEDED',
        amountMinor: 90_000,
        currency: 'USD',
        pspFeeMinor: 2_700,
      })

      const dispRes = await harness.service.ingestPaymentEvent({
        eventId: 'evt-disp-opened-1',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'DISPUTED',
      })
      expect(dispRes.deduplicated).toBe(false)
      expect(dispRes.currentStatus).toBe('DISPUTED')

      // 重复 DISPUTED 事件重放不重复生成争议记录
      const dispReplay = await harness.service.ingestPaymentEvent({
        eventId: 'evt-disp-opened-1',
        tenantId: TENANT_A,
        paymentRequestId: payReq.id,
        reportedStatus: 'DISPUTED',
      })
      expect(dispReplay.deduplicated).toBe(true)

      const disputesA = harness.service.getDisputes(TENANT_A)
      expect(disputesA).toHaveLength(1)
      expect(harness.service.getDisputes(TENANT_B)).toHaveLength(0)

      const dispute = disputesA[0]
      expect(dispute).toBeDefined()
      expect(dispute?.tenantId).toBe(TENANT_A)
      expect(dispute?.paymentRequestId).toBe(payReq.id)
      expect(Date.parse(dispute?.submitByIso ?? '')).toBeGreaterThan(harness.nowMs())

      const checklistText = (dispute?.evidenceChecklist ?? []).join(' | ')
      expect((dispute?.evidenceChecklist ?? []).length).toBeGreaterThanOrEqual(3)
      expect(checklistText).toMatch(/形式发票|proforma|invoice/i)
      expect(checklistText).toMatch(/沟通|communication|chat|email|inquiry/i)
      expect(checklistText).toMatch(/物流|签收|delivery|shipping|tracking|pod/i)
    })

    it('E4-05 拒付率超标熔断：拒付率超过 maxChargebackRateBps 时冻结该租户继续创建收款链接且不影响其他租户', async () => {
      // 阈值设为 2500 bps (25%)
      const harness = createHarness({ maxChargebackRateBps: 2_500 })
      const ownerA = makeCtx({ tenantId: TENANT_A, role: 'OWNER', trustLevel: 'T2' })
      const ownerB = makeCtx({ tenantId: TENANT_B, role: 'OWNER', trustLevel: 'T2' })
      const acctA = await setupActivePayoutAccount(harness, ownerA)
      const acctB = await setupActivePayoutAccount(harness, ownerB, {
        beneficiaryName: 'Tenant B Hardware Pte Ltd',
        maskedAccountDisplay: 'OCBC-SG ****3030',
      })

      const quoteA = await createAndSendQuote(harness, ownerA, acctA.id, {
        lines: [{ sku: 'BATCH-1', description: 'Batch Units', quantity: 20, unitPriceMinor: 10_000 }],
      })
      const quoteB = await createAndSendQuote(harness, ownerB, acctB.id)

      const createdReqs: string[] = []
      for (let i = 1; i <= 5; i += 1) {
        const req = await harness.service.createMilestonePaymentLink(ownerA, {
          quoteId: quoteA.id,
          milestoneKind: 'CUSTOM',
          amountMinor: 10_000,
          channel: 'AIRWALLEX_DIRECT',
          expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
          idempotencyKey: `idem-cb-rate-${i}`,
        })
        await harness.service.ingestPaymentEvent({
          eventId: `evt-cb-paid-${i}`,
          tenantId: TENANT_A,
          paymentRequestId: req.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: 10_000,
          currency: 'USD',
          pspFeeMinor: 300,
        })
        createdReqs.push(req.id)
      }

      // 1 / 5 = 20% = 2000 bps < 2500 bps，未触发熔断
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-cb-dispute-1',
        tenantId: TENANT_A,
        paymentRequestId: createdReqs[0] as string,
        reportedStatus: 'DISPUTED',
      })
      expect(harness.service.isTenantPaymentFrozenByChargebackRate(TENANT_A)).toBe(false)

      // 再多 1 笔拒付：2 / 5 = 40% (4000 bps > 2500 bps)，触发熔断冻结
      await harness.service.ingestPaymentEvent({
        eventId: 'evt-cb-dispute-2',
        tenantId: TENANT_A,
        paymentRequestId: createdReqs[1] as string,
        reportedStatus: 'DISPUTED',
      })
      expect(harness.service.isTenantPaymentFrozenByChargebackRate(TENANT_A)).toBe(true)
      expect(harness.service.isTenantPaymentFrozenByChargebackRate(TENANT_B)).toBe(false)

      // 被冻结的 Tenant A 无法继续创建新收款链接
      await expectAppError(
        () =>
          harness.service.createMilestonePaymentLink(ownerA, {
            quoteId: quoteA.id,
            milestoneKind: 'CUSTOM',
            amountMinor: 10_000,
            channel: 'AIRWALLEX_DIRECT',
            expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
            idempotencyKey: 'idem-cb-frozen-blocked',
          }),
        ['forbidden', 'precondition_failed', 'invalid_state', 'gate_blocked'],
      )

      // Tenant B 收款完全不受影响
      const bPay = await harness.service.createMilestonePaymentLink(ownerB, {
        quoteId: quoteB.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 10_000,
        channel: 'HYPERSWITCH_PAYPAL',
        expiresAtIso: new Date(harness.nowMs() + HOURS_24_MS).toISOString(),
        idempotencyKey: 'idem-cb-tenant-b-ok',
      })
      expect(bPay.status).toBe('PENDING')
    })

    it('E4-06 税务合规提示：getTaxComplianceHint(MY) 返回商户自理说明及马来西亚 LHDN MyInvois 电子发票门槛提示', () => {
      const harness = createHarness()

      const myHint = harness.service.getTaxComplianceHint('MY')
      expect(myHint.merchantSelfManaged).toBe(true)
      expect(myHint.eInvoiceHint).not.toBeNull()
      expect(myHint.eInvoiceHint ?? '').toMatch(/LHDN/i)
      expect(myHint.eInvoiceHint ?? '').toMatch(/MyInvois/i)
      expect(myHint.eInvoiceHint ?? '').toMatch(/300|3[,.]?000[,.]?000|MYR|门槛|threshold/i)

      const sgHint = harness.service.getTaxComplianceHint('SG')
      expect(sgHint.merchantSelfManaged).toBe(true)
      expect(sgHint.eInvoiceHint).toBeNull()
    })
  })
})
