// E1-04/06/07/09. Local Worker, two synthetic member sessions and the shared runtime.
// Revisions use the quote service explicitly; approving in this fixture does not deliver mail.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

type Quote = ReturnType<LocalPlatformCluster['runtime']['tradePayments']['viewQuoteByBuyerToken']>

// Keep links and their signatures out of assertion reports.
function visible(q: Quote) {
  const { id, inquiryId, quoteNumber, version, status, approvedByUserId, lines, totalAmountMinor, currency, incoterm, validUntilIso } = q
  return { id, inquiryId, quoteNumber, version, status, approvedByUserId, lines, totalAmountMinor, currency, incoterm, validUntilIso }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('tracks sales edits and separate owner approvals across two equal-priced versions with two storefront reads each', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('External or payment operations are unavailable')
  })
  vi.stubGlobal('fetch', offline)
  let time = Date.parse('2031-02-05T15:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, crmInquiries, tradePayments, growthOps, adapters, modelGateway } = cluster.runtime
  expect(adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  vi.spyOn(modelGateway, 'invoke').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'createHostedCheckout').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'refundPayment').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'handleWebhook').mockImplementation(offline)

  const slug = 'sales-review'
  const ip = '192.0.2.45'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@shop.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'review-owner',
    tenantName: 'Sales review',
    tenantSlug: slug,
    idempotencyKey: 'fixture-review-register',
    ip,
  })
  const tenantId = tenant.id
  const context = (userId: string) => tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  function session(userId: string) {
    const key = randomUUID()
    cluster.registerAdminBearerToken(key, { tenantId, userId, locale: 'en' })
    return async function rpc<T = unknown>(name: string, body: object) {
      const response = await cluster.fetch(
        new Request('https://admin.platform.local/api/rpc/' + name, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      expect(response.status, name).toBe(200)
      const envelope = (await response.json()) as { ok: boolean; data: T }
      expect(envelope.ok, name).toBe(true)
      return envelope.data
    }
  }

  const ownerRpc = session(owner.userId)
  const domainHostname = slug + '.sites.neutral-host.test'
  const site = 'https://' + domainHostname
  const initialData: PageData = {
    root: { props: { title: 'Sales review' } },
    content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Pendant lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await ownerRpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await ownerRpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })
  const email = 'sales@shop.example'
  const invite = await tenancy.inviteMember(context(owner.userId), { email, role: 'SALES' })
  const sales = await tenancy.acceptInvite({ inviteId: invite.id, userId: 'review-sales', email })
  expect(sales).toMatchObject({ tenantId, role: 'SALES', status: 'ACTIVE' })
  expect(sales.userId).not.toBe(owner.userId)
  const salesRpc = session(sales.userId)
  crmInquiries.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [sales.userId] })
  // In-memory prerequisite only, never a real step-up or bank account.
  await tenancy.recordStepUpAuth(context(owner.userId))
  const account = await ownerRpc<{ id: string; status: string }>('payoutAccounts.propose', {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Fixture only',
    maskedAccountDisplay: 'NOT-A-BANK-ACCOUNT',
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')

  const buyerEmail = 'samples@buyer.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  async function ask(idempotencyKey: string, message: string, mergedSubmissionCount: number) {
    const response = await cluster.fetch(
      new Request(site + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.71', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({
          entryKind: 'QUOTE_FORM',
          idempotencyKey,
          buyerEmail,
          buyerName: 'Sample Buyer',
          message,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(201)
    const { inquiryId } = (await response.json()) as { inquiryId: string }
    expect(inquiryId).toBeTypeOf('string')
    const rows = await salesRpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list', { salesOwnOnly: true })
    expect(rows).toMatchObject([{ id: inquiryId, assignedToUserId: sales.userId, mergedSubmissionCount, message: expect.stringContaining(message) }])
    return inquiryId
  }

  const inquiryId = await ask('pendant-original', 'Please quote four pendant lights in matte black.', 1)
  const terms = { inquiryId, incoterm: 'FOB', currency: 'USD', validUntilIso: '2031-02-20T00:00:00Z' }
  const black = { sku: 'P-1', description: 'Matte black pendant', quantity: 4, unitPriceMinor: 1250 }
  const white = { ...black, description: 'Matte white pendant' }
  const events = () =>
    growthOps.auditLedger
      .queryForTenant(tenantId)
      .filter((e) => e.targetType === 'quote')
      .map((e) => [e.action, e.targetId, e.actorKind, e.actorId, e.safeMetadata.quoteNumber, e.safeMetadata.version])
  const number = 'QT-2031-0001'
  async function ownerReview(draft: Quote, version: number, line: typeof black) {
    const expected = { ...terms, id: draft.id, quoteNumber: number, version, lines: [line], totalAmountMinor: 5000 }
    expect(visible(draft)).toStrictEqual({ ...expected, status: 'DRAFT', approvedByUserId: null })
    const before = events()
    const approved = await ownerRpc<Quote>('quotes.approveAndSend', { quoteId: draft.id })
    const reviewed = { ...expected, approvedByUserId: owner.userId }
    expect(visible(approved)).toStrictEqual({ ...reviewed, status: 'SENT' })
    const sent = [...before, ['quote.sent', draft.id, 'USER', owner.userId, number, version]]
    expect(events()).toStrictEqual(sent)
    for (let read = 0; read < 2; read++) {
      time += 1000
      const response = await cluster.fetch(new Request(site + '/_api/quote/' + encodeURIComponent(approved.buyerViewToken)))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(visible((await response.json()) as Quote)).toStrictEqual({ ...reviewed, status: 'VIEWED' })
      expect(events()).toStrictEqual([...sent, ['quote.viewed', draft.id, 'BUYER', 'BUYER', number, version]])
    }
  }
  const first = await salesRpc<Quote>('quotes.createDraft', { ...terms, payoutAccountId: account.id, lines: [black], idempotencyKey: 'pendant-draft' })
  expect(events()).toStrictEqual([['quote.created', first.id, 'USER', sales.userId, number, 1]])
  await ownerReview(first, 1, black)
  const original = events()
  time += 60_000
  expect(await ask('pendant-finish', 'Please switch the finish to matte white. No other changes.', 2)).toBe(inquiryId)
  expect(events()).toStrictEqual(original)
  // The salesperson makes the edit; a buyer note cannot approve or revise a quote.
  const revised = await tradePayments.reviseQuote(context(sales.userId), first.id, [white])
  expect(revised.id).not.toBe(first.id)
  expect(events()).toStrictEqual([...original, ['quote.revised', revised.id, 'USER', sales.userId, number, 2]])
  await ownerReview(revised, 2, white)
  expect(events()).toHaveLength(6)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(mail).toHaveBeenCalledTimes(2)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(tradePayments.listSettlementRows(tenantId)).toHaveLength(0)
  expect(offline).not.toHaveBeenCalled()
})
