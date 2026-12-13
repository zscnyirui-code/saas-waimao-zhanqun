// E1-01/04/05/06/09. In-process storefront + merchant API, local approval state only.
// No buyer URL, signature or full quote is passed to an assertion, even on failure.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

type Quote = ReturnType<LocalPlatformCluster['runtime']['tradePayments']['viewQuoteByBuyerToken']>

function summary(q: Quote) {
  const { id, inquiryId, quoteNumber, version, status, approvedByUserId, currency, incoterm, lines, totalAmountMinor, validUntilIso } = q
  return { id, inquiryId, quoteNumber, version, status, approvedByUserId, currency, incoterm, lines, totalAmountMinor, validUntilIso }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('preserves a quote retried across UTC New Year without consuming either of the next two buyer-visible numbers', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('No external requests or payment operations')
  })
  vi.stubGlobal('fetch', offline)
  let time = Date.parse('2031-12-31T23:59:59Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, adapters, tradePayments, growthOps } = cluster.runtime
  expect(adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  vi.spyOn(adapters.payment, 'createHostedCheckout').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'refundPayment').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'handleWebhook').mockImplementation(offline)

  const ip = '192.0.2.52'
  const slug = 'annual-sample'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@annual.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'annual-owner',
    tenantName: 'Annual Sample',
    tenantSlug: slug,
    idempotencyKey: 'fixture-register',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  async function rpc<T>(procedure: string, data: object) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      }),
    )
    expect(response.status, procedure).toBe(200)
    const envelope = (await response.json()) as { ok: boolean; data: T }
    expect(envelope.ok, procedure).toBe(true)
    return envelope.data
  }

  const domainHostname = slug + '.sites.neutral-host.test'
  const site = 'https://' + domainHostname
  const initialData: PageData = {
    root: { props: { title: 'Annual Sample' } },
    content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Workshop lighting', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })

  // Synthetic step-up and a non-bank fixture only. No external beneficiary, checkout or webhook.
  await tenancy.recordStepUpAuth(tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() }))
  const account = await rpc<{ id: string; status: string }>('payoutAccounts.propose', {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Fixture only',
    maskedAccountDisplay: 'NOT-A-BANK-ACCOUNT',
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const validUntilIso = '2032-01-10T00:00:00Z'
  async function inquiry(sku: string, quantity: number, unitPriceMinor: number) {
    const buyerEmail = sku.toLowerCase() + '@buyer.example'
    // Suppress automatic inquiry receipts, even in the local mailbox.
    await adapters.mail.addSuppression(tenantId, buyerEmail)
    const response = await cluster.fetch(
      new Request(site + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.51', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({
          entryKind: 'QUOTE_FORM',
          idempotencyKey: 'ask-' + sku,
          buyerEmail,
          buyerName: 'Example Buyer',
          message: 'Could you quote the workshop lamp ' + sku + '?',
          requestedQuantity: quantity,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(201)
    const { inquiryId } = (await response.json()) as { inquiryId: string }
    expect(inquiryId).toBeTypeOf('string')
    const lines = [{ sku, description: 'Workshop lamp ' + sku, quantity, unitPriceMinor }]
    const body = { inquiryId, lines, validUntilIso, currency: 'USD', incoterm: 'FOB' }
    return {
      body,
      create: () => rpc<Quote>('quotes.createDraft', { ...body, idempotencyKey: 'quote-' + sku, payoutAccountId: account.id }),
    }
  }
  const prior = await inquiry('DESK', 3, 1250)
  const first = await inquiry('WALL', 4, 2125)
  const second = await inquiry('RAIL', 5, 3080)
  const requests = [prior, first, second]
  const ids = requests.map((row) => row.body.inquiryId)
  expect(new Set(ids).size).toBe(3)
  const inbox = await rpc<{ id: string }[]>('inquiries.list', {})
  expect(inbox.map((row) => row.id).sort()).toStrictEqual([...ids].sort())
  const send = vi.spyOn(adapters.mail, 'sendMail')
  const endOfYear = await prior.create()
  expect(summary(endOfYear)).toMatchObject({ ...prior.body, quoteNumber: 'QT-2031-0001', status: 'DRAFT', approvedByUserId: null })
  time += 2_000
  const retried = await prior.create()
  expect(summary(retried)).toStrictEqual(summary(endOfYear))
  const next = await first.create()
  const last = await second.create()
  const cases = [
    [prior, retried, 'QT-2031-0001', 3750],
    [first, next, 'QT-2032-0001', 8500],
    [second, last, 'QT-2032-0002', 15400],
  ] as const
  expect(new Set(cases.map(([, q]) => q.id)).size).toBe(3)
  const audit = () => growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.targetType === 'quote')
  expect(audit().map((row) => [row.action, row.targetId])).toStrictEqual(cases.map(([, q]) => ['quote.created', q.id]))

  for (const [order, draft, quoteNumber, totalAmountMinor] of cases) {
    const expected = { ...order.body, id: draft.id, version: 1, quoteNumber, totalAmountMinor }
    expect(summary(draft)).toStrictEqual({ ...expected, status: 'DRAFT', approvedByUserId: null })
    // The synthetic owner explicitly approves each document; SENT here is an in-memory state, not a delivery.
    const approved = await rpc<Quote>('quotes.approveAndSend', { quoteId: draft.id })
    expect(summary(approved)).toStrictEqual({ ...expected, status: 'SENT', approvedByUserId: userId })
    const response = await cluster.fetch(new Request(site + '/_api/quote/' + encodeURIComponent(approved.buyerViewToken)))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-robots-tag')).toContain('noindex')
    expect(summary((await response.json()) as Quote)).toStrictEqual({ ...expected, status: 'VIEWED', approvedByUserId: userId })
    expect(
      audit()
        .filter((row) => row.targetId === draft.id)
        .map((row) => [row.action, row.actorKind, row.safeMetadata.quoteNumber]),
    ).toStrictEqual([
      ['quote.created', 'USER', quoteNumber],
      ['quote.sent', 'USER', quoteNumber],
      ['quote.viewed', 'BUYER', quoteNumber],
    ])
  }
  expect(audit().length).toBe(9)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(adapters.mail.listInboxForTenant(tenantId).length).toBe(0)
  expect(send.mock.calls.length).toBe(0)
  expect(tradePayments.listSettlementRows(tenantId)).toHaveLength(0)
  expect(offline.mock.calls.length).toBe(0)
})
