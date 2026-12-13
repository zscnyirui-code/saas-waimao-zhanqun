// D5-02/05 → D1-06 → D2-01/04. Synthetic buyers explicitly submit a separate message.
// Neither a browser nor an automatic session, consent or budget binding is implied.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('routes explicit English chat messages to alternating sales inboxes even when the first buyer retries after a budget prompt', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn((): never => {
    throw new Error('Unexpected external request or model call')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2031-02-03T08:00:00Z') })
  const { tenancy, modelGateway, crmInquiries, adapters, growthOps } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  vi.spyOn(modelGateway, 'invoke').mockImplementation(network)
  const ip = '192.0.2.56'
  const slug = 'fixture-chat-routing'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture-lamp.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-lamp-owner',
    tenantName: 'Fixture chat routing',
    tenantSlug: slug,
    idempotencyKey: 'fixture-chat-register',
    ip,
  })
  const tenantId = tenant.id
  function sessionFor(userId: string) {
    const key = randomUUID()
    cluster.registerAdminBearerToken(key, { tenantId, userId, locale: 'en' })
    return key
  }
  const ownerSession = sessionFor(owner.userId)
  async function rpc<T = unknown>(name: string, body: unknown = {}, session = ownerSession) {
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
    root: { props: { title: 'Fixture chat routing' } },
    content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline: 'Workshop lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })

  const merchant = tenancy.switchTenantContext({ targetTenantId: tenantId, userId: owner.userId, requestId: randomUUID() })
  type Inbox = ReturnType<typeof crmInquiries.listMerchantInquiries>
  async function inviteSales(userId: string) {
    const email = userId + '@sales.example'
    const invitation = await tenancy.inviteMember(merchant, { email, role: 'SALES' })
    const membership = await tenancy.acceptInvite({ inviteId: invitation.id, userId, email })
    expect(membership).toMatchObject({ userId, tenantId, status: 'ACTIVE', role: 'SALES' })
    const session = sessionFor(userId)
    return { userId, inbox: () => rpc<Inbox>('inquiries.list', { salesOwnOnly: true }, session) }
  }
  const first = await inviteSales('sales-a')
  const second = await inviteSales('sales-b')
  crmInquiries.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [first.userId, second.userId] })
  const all = () => rpc<Inbox>('inquiries.list')
  const contacts = () => crmInquiries.listContacts(tenantId)
  const events = () => growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.targetType === 'inquiry')
  const receipts = vi.spyOn(adapters.mail, 'sendMail')
  const submissions = vi.spyOn(crmInquiries, 'submitInquiry')
  const post = (route: 'chat' | 'inquiry', data: object) =>
    cluster.fetch(
      new Request('https://' + domainHostname + '/_api/' + route, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.32', 'cf-ipcountry': 'GB' },
        body: JSON.stringify(data),
      }),
    )

  // A budget flag is provided to the real chat handler. No inference about wallet accounting.
  const finish = { sessionId: 'fixture-finish', visitorMessage: 'Can you customise the finish of the desk lamp?' }
  const timing = { sessionId: 'fixture-timing', visitorMessage: 'What are the lead-times for the wall lamp?' }
  for (const chat of [finish, timing]) {
    for (const exhausted of [false, true]) {
      const response = await post('chat', { ...chat, dailyChatBudgetExhausted: exhausted })
      expect(response.status).toBe(200)
      const reply = (await response.json()) as { replyText: string; mode: string; aiDisclosureIncluded: boolean }
      expect(reply.aiDisclosureIncluded).toBe(true)
      expect(reply.replyText).toMatch(/^\[AI Assistant\]/)
      expect(reply.mode).toBe(exhausted ? 'BUDGET_DEGRADED_LEAVE_MESSAGE' : 'LEAD_CAPTURE_PROMPT')
      expect(reply.replyText).toContain(exhausted ? 'Please leave your name, email' : 'Please share your name, business email')
    }
  }
  expect(submissions).not.toHaveBeenCalled()
  expect(receipts).not.toHaveBeenCalled()
  expect(await all()).toStrictEqual([])
  expect(contacts()).toStrictEqual([])
  expect(events()).toStrictEqual([])

  // Each buyer opts in to sharing the text below, not their chat transcript.
  const a = {
    buyerEmail: 'desk@buyer.example',
    buyerName: 'Desk buyer',
    requestedQuantity: 120,
    idempotencyKey: 'desk-message',
    message: 'Please contact me about 120 blue desk lamps.',
  }
  const b = {
    buyerEmail: 'wall@buyer.example',
    buyerName: 'Wall buyer',
    requestedQuantity: 80,
    idempotencyKey: 'wall-message',
    message: 'Please contact me about timing for 80 wall lamps.',
  }
  for (const buyer of [a, b]) await adapters.mail.addSuppression(tenantId, buyer.buyerEmail)
  async function submit(buyer: typeof a, replay = false) {
    const response = await post('inquiry', { ...buyer, entryKind: 'AI_CHAT_HANDOFF', hasValidMxRecord: true, turnstileVerified: true })
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
    return receipt.inquiryId
  }
  const expected = (id: string, buyer: typeof a, assignedToUserId: string) => ({
    tenantId,
    id,
    assignedToUserId,
    buyerEmail: buyer.buyerEmail,
    buyerName: buyer.buyerName,
    message: buyer.message,
    status: 'NEW',
    firstRespondedAtIso: null,
    mergedSubmissionCount: 1,
    contactId: expect.any(String),
  })
  const firstId = await submit(a)
  const firstRows = await first.inbox()
  expect(firstRows).toMatchObject([expected(firstId, a, first.userId)])
  expect(await submit(a, true)).toBe(firstId)
  expect(await all()).toStrictEqual(firstRows)
  expect(await second.inbox()).toStrictEqual([])
  expect(receipts).toHaveBeenCalledTimes(1)

  const secondId = await submit(b)
  expect(secondId).not.toBe(firstId)
  const secondRows = await second.inbox()
  expect(secondRows).toMatchObject([expected(secondId, b, second.userId)])
  expect(await first.inbox()).toStrictEqual(firstRows)
  const both = await all()
  expect(both).toHaveLength(2)
  expect(both).toEqual(expect.arrayContaining([...firstRows, ...secondRows]))
  expect(new Set(both.map((row) => row.contactId)).size).toBe(2)
  expect(contacts()).toHaveLength(2)
  for (const row of both) {
    expect(contacts().find((c) => c.id === row.contactId)).toMatchObject({ tenantId, email: row.buyerEmail, inquiryCount: 1 })
  }
  const audit = { tenantId, actorKind: 'BUYER', action: 'inquiry.submitted', safeMetadata: { entryKind: 'AI_CHAT_HANDOFF', syntheticProbe: false } }
  expect(events()).toMatchObject([
    { ...audit, targetId: firstId },
    { ...audit, targetId: secondId },
  ])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(receipts).toHaveBeenCalledTimes(2)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(network).not.toHaveBeenCalled()
})
