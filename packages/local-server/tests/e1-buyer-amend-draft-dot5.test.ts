// E1-01/04/07/09. Real local Worker and merchant RPC, then explicit operator revisions
// on that runtime's quote service. No automatic pricing, approval, delivery or live account.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster, type LocalPlatformCluster } from '../src/index.ts'

type Draft = Awaited<ReturnType<LocalPlatformCluster['runtime']['tradePayments']['createQuoteDraft']>>

// Keep signed data out of assertions and test reports.
function fields(q: Draft) {
  const {
    id,
    tenantId,
    inquiryId,
    quoteNumber,
    version,
    status,
    approvedByUserId,
    currency,
    incoterm,
    taxResponsibilityHint,
    lines,
    totalAmountMinor,
    payoutAccountId,
    validUntilIso,
  } = q
  return {
    id,
    tenantId,
    inquiryId,
    quoteNumber,
    version,
    status,
    approvedByUserId,
    currency,
    incoterm,
    taxResponsibilityHint,
    lines,
    totalAmountMinor,
    payoutAccountId,
    validUntilIso,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps two unsent revisions tied to the amended request and leaves the next quote number available', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('No external requests, approvals, buyer opens or payment operations')
  })
  vi.stubGlobal('fetch', offline)
  let time = Date.parse('2031-06-10T10:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, tradePayments, crmInquiries, adapters, growthOps } = cluster.runtime
  expect(adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  vi.spyOn(adapters.payment, 'createHostedCheckout').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'refundPayment').mockImplementation(offline)
  vi.spyOn(adapters.payment, 'handleWebhook').mockImplementation(offline)
  vi.spyOn(tradePayments, 'approveAndSendQuote').mockImplementation(offline)
  vi.spyOn(tradePayments, 'viewQuoteByBuyerToken').mockImplementation(offline)
  const ip = '192.0.2.56'
  const slug = 'amend-lighting'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture-lamp.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-lamp-owner',
    tenantName: 'Fixture Lamps',
    tenantSlug: slug,
    idempotencyKey: 'fixture-amend-register',
    ip,
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  async function rpc<T = unknown>(name: string, body: unknown = {}) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, name).toBe(200)
    const envelope = (await response.json()) as { ok: boolean; data: T }
    expect(envelope.ok, name).toBe(true)
    return envelope.data
  }

  const domainHostname = slug + '.sites.neutral-host.test'
  const initialData: PageData = {
    root: { props: { title: 'Fixture Lamps' } },
    content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline: 'Workshop lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })

  // Synthetic prerequisite for creating a draft, never a bank connection.
  const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenantId, requestId: randomUUID() })
  await tenancy.recordStepUpAuth(ctx)
  const account = await rpc<{ id: string; status: string }>('payoutAccounts.propose', {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Fixture Only',
    maskedAccountDisplay: 'NOT-A-BANK-ACCOUNT',
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const buyer = 'buyer@lighting.example'
  const other = 'buyer@fixture-shop.example'
  for (const email of [buyer, other]) await adapters.mail.addSuppression(tenantId, email)
  const receipts = vi.spyOn(adapters.mail, 'sendMail')
  const first = { buyerEmail: buyer, idempotencyKey: 'request-desk', message: 'Please quote 12 DESK lamps.' }
  const add = { buyerEmail: buyer, idempotencyKey: 'add-wall', message: 'Please add 4 WALL lamps to the same quote.' }
  const adjust = { buyerEmail: buyer, idempotencyKey: 'change-quantity', message: 'Our final quantities are 9 DESK and 6 WALL lamps.' }
  const second = { buyerEmail: other, idempotencyKey: 'second-wall', message: 'Please quote 2 WALL lamps.' }
  async function ask(request: typeof first, replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + domainHostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.52', 'cf-ipcountry': 'SE' },
        body: JSON.stringify({ entryKind: 'QUOTE_FORM', buyerName: 'Example Buyer', turnstileVerified: true, hasValidMxRecord: true, ...request }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
    return receipt.inquiryId
  }
  const requestId = await ask(first)
  const inbox = () => rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list')
  async function readChanges(messages: string[]) {
    const rows = await inbox()
    expect(rows).toMatchObject([{ id: requestId, buyerEmail: buyer, mergedSubmissionCount: messages.length, status: 'NEW', firstRespondedAtIso: null }])
    const [row] = rows
    if (!row) throw new Error('Expected a single buyer conversation')
    for (const message of messages) expect(row.message.split(message)).toHaveLength(2)
    return rows
  }

  const terms = { currency: 'USD', incoterm: 'DAP', validUntilIso: '2031-06-30T00:00:00Z', payoutAccountId: account.id }
  const desk = { sku: 'DESK', description: 'Desk lamp', quantity: 12, unitPriceMinor: 1575 }
  const wall = { sku: 'WALL', description: 'Wall lamp', quantity: 4, unitPriceMinor: 2450 }
  const finalLines = [
    { ...desk, quantity: 9 },
    { ...wall, quantity: 6 },
  ]
  const create = (inquiryId: string, lines: Draft['lines']) =>
    rpc<Draft>('quotes.createDraft', { ...terms, inquiryId, lines, idempotencyKey: 'draft-' + inquiryId })
  const quoteAudit = () => growthOps.auditLedger.queryForTenant(tenantId).filter((row) => row.targetType === 'quote')
  const shared = {
    ...terms,
    tenantId,
    status: 'DRAFT',
    approvedByUserId: null,
    taxResponsibilityHint: expect.stringContaining('DAP'),
  }
  const original = { ...shared, quoteNumber: 'QT-2031-0001', inquiryId: requestId }
  await readChanges([first.message])
  const v1 = fields(await create(requestId, [desk]))
  expect(v1).toStrictEqual({ ...original, id: expect.any(String), version: 1, lines: [desk], totalAmountMinor: 18900 })

  // The fixture acts as the quoting merchant: read each change, then explicitly enter the new lines.
  time += 60_000
  expect(await ask(add)).toBe(requestId)
  await readChanges([first.message, add.message])
  expect(quoteAudit()).toHaveLength(1)
  const v2 = fields(await tradePayments.reviseQuote(ctx, v1.id, [desk, wall]))
  expect(v2).toStrictEqual({ ...original, id: expect.any(String), version: 2, lines: [desk, wall], totalAmountMinor: 28700 })

  time += 60_000
  expect(await ask(adjust)).toBe(requestId)
  const before = await readChanges([first.message, add.message, adjust.message])
  expect(quoteAudit()).toHaveLength(2)
  const v3 = fields(await tradePayments.reviseQuote(ctx, v2.id, finalLines))
  expect(v3).toStrictEqual({ ...original, id: expect.any(String), version: 3, lines: finalLines, totalAmountMinor: 28875 })
  expect(new Set([v1.id, v2.id, v3.id]).size).toBe(3)
  const recorded = quoteAudit()
  const event = { actorKind: 'USER', actorId: owner.userId, tenantId }
  const chain = (q: typeof v1, prior?: typeof v1) => ({
    ...event,
    action: prior ? 'quote.revised' : 'quote.created',
    targetId: q.id,
    safeMetadata: {
      quoteNumber: q.quoteNumber,
      version: q.version,
      totalAmountMinor: q.totalAmountMinor,
      ...(prior ? { previousQuoteId: prior.id, previousVersion: prior.version } : {}),
    },
  })
  expect(recorded).toMatchObject([chain(v1), chain(v2, v1), chain(v3, v2)])

  // Replay the buyer's earlier addition and the original create request. The latter returns
  // its cached receipt, not a read of the current version.
  expect(await ask(add, true)).toBe(requestId)
  expect((await create(requestId, [desk])).id).toBe(v1.id)
  expect(await inbox()).toStrictEqual(before)
  expect(quoteAudit()).toStrictEqual(recorded)

  const nextInquiryId = await ask(second)
  expect(nextInquiryId).not.toBe(requestId)
  expect((await inbox()).find((row) => row.id === nextInquiryId)).toMatchObject({ buyerEmail: other, message: second.message })
  const nextLines = [{ ...wall, quantity: 2 }]
  const next = fields(await create(nextInquiryId, nextLines))
  expect(next).toStrictEqual({
    ...shared,
    id: expect.any(String),
    inquiryId: nextInquiryId,
    quoteNumber: 'QT-2031-0002',
    version: 1,
    lines: nextLines,
    totalAmountMinor: 4900,
  })
  expect(quoteAudit()).toMatchObject([chain(v1), chain(v2, v1), chain(v3, v2), chain(next)])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(receipts).toHaveBeenCalledTimes(4)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(offline).not.toHaveBeenCalled()
})
