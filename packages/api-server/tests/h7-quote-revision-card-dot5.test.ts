// H7-02/03/05 + E1-04/07: the caller supplies the exact version ID to each turn.
// No assistant confirmation or quote approval is issued. The test does not assume
// automatic version resolution, a price-generating model or a dispatch integration.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type MerchantAssistantTurnResult } from '@platform/orchestration'
import type { QuoteVersionRecord } from '@platform/trade-payments'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('同单号报价修订前后：助手预览不带动作，发送意图逐版产生独立待确认卡，不代替商户批准', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn((): never => {
    throw new Error('This test is local and draft-only')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T10:00:00Z') })
  const { adapters, tenancy, tradePayments, orchestration, growthOps } = runtime
  expect(adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const checkout = vi.spyOn(adapters.payment, 'createHostedCheckout')
  const link = vi.spyOn(tradePayments, 'createMilestonePaymentLink')
  const approval = vi.spyOn(tradePayments, 'approveAndSendQuote')
  const confirmation = vi.spyOn(orchestration, 'confirmAssistantActionCard')
  const ip = '192.0.2.39'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@lights.example' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: randomUUID(),
    tenantName: 'Sample Lights',
    tenantSlug: 'sample-lights-quote',
    idempotencyKey: 'register-sample-lights',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  const session = randomUUID()
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { tenantId, userId } : null) })
  async function rpc<T>(procedure: string, body: object) {
    const response = await api.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, procedure).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: T }
    expect(result.ok, procedure).toBe(true)
    return result.data
  }

  // In-memory identity/step-up events and a synthetic non-bank record for E1.
  await tenancy.recordStepUpAuth(ctx)
  const account = await rpc<{ id: string; status: string }>('payoutAccounts.propose', {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Sample Lights',
    maskedAccountDisplay: 'NOT-A-BANK-ACCOUNT',
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const buyerEmail = 'sample@buyer.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const { inquiry } = await runtime.crmInquiries.submitInquiry({
    tenantId,
    idempotencyKey: 'sample-quote-request',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Sample Buyer',
    buyerEmail,
    message: 'Please quote twelve square LED panels.',
    requestedQuantity: 12,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.37',
    resolvedCountryCode: 'SE',
  })
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const lines = (unitPriceMinor: number) => [{ sku: 'LED-P12', description: 'Square LED panel', quantity: 12, unitPriceMinor }]
  const draft = await rpc<QuoteVersionRecord>('quotes.createDraft', {
    inquiryId: inquiry.id,
    payoutAccountId: account.id,
    incoterm: 'FOB',
    currency: 'USD',
    validUntilIso: '2027-01-12T00:00:00Z',
    idempotencyKey: 'panel-quotation',
    lines: lines(1250),
  })
  // Keep signed links and account details out of assertion output.
  async function requestCard(quote: QuoteVersionRecord, version: number, total: number) {
    expect([quote.inquiryId, quote.version, quote.totalAmountMinor, quote.status, quote.approvedByUserId]).toEqual([inquiry.id, version, total, 'DRAFT', null])
    const turn = (utterance: string) => rpc<MerchantAssistantTurnResult>('assistant.chatTurn', { targetId: quote.id, utterance })
    const preview = await turn('起草报价单 ' + quote.quoteNumber + '，不要发送')
    expect(preview).toMatchObject({
      intent: 'PREPARE_QUOTE_DRAFT',
      mode: 'DIRECT_READONLY_ANSWER',
      confirmationCard: null,
      dataPayload: { targetId: quote.id, autoSent: false },
    })
    const request = await turn('发送报价单 ' + quote.quoteNumber + ' 给 ' + buyerEmail)
    expect(request.intent).toBe('SEND_APPROVED_QUOTE')
    expect(request.mode).toBe('CONFIRMATION_REQUIRED')
    const card = request.confirmationCard
    if (!card) throw new Error('Missing quote approval card')
    expect(card.cardId.length).toBeGreaterThan(0)
    expect(card).toMatchObject({
      tenantId,
      requestedByUserId: userId,
      intent: 'SEND_APPROVED_QUOTE',
      requiredPermission: 'quote.send',
      status: 'PENDING_CONFIRMATION',
      impactPreview: { targetId: quote.id, promptPreview: request.redactedPromptPreview },
    })
    expect(JSON.stringify(request)).not.toContain(buyerEmail)
    return card
  }
  const original = await requestCard(draft, 1, 15000)
  const revised = await tradePayments.reviseQuote(ctx, draft.id, lines(1200))
  expect(revised.quoteNumber).toBe(draft.quoteNumber)
  expect(revised.id).not.toBe(draft.id)
  const replacement = await requestCard(revised, 2, 14400)
  expect(replacement.cardId).not.toBe(original.cardId)
  expect([original.impactPreview.targetId, replacement.impactPreview.targetId]).toEqual([draft.id, revised.id])

  const events = growthOps.auditLedger.queryForTenant(tenantId)
  expect(events.filter((e) => e.targetType === 'quote').map((e) => [e.action, e.targetId])).toEqual([
    ['quote.created', draft.id],
    ['quote.revised', revised.id],
  ])
  expect(events.some((e) => e.action === 'assistant.action_card_confirmed')).toBe(false)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(tradePayments.listSettlementRows(tenantId)).toHaveLength(0)
  for (const spy of [confirmation, approval, mail, link, checkout, model, outbound]) expect(spy).not.toHaveBeenCalled()
})
