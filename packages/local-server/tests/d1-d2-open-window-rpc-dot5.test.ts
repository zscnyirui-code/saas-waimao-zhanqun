// D1-01/05/06/10, D2-07, D4-01. JSON Worker → in-memory CRM → owner RPC.
// D2 says “short”; ten minutes inclusive is the current local policy, not a new SLA.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the ten-minute supplement with the open original, but the next millisecond starts a separate product request for that contact', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn((): never => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const start = Date.parse('2026-12-13T08:00:00.000Z')
  let time = start
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, catalogFacts, crmInquiries, adapters, growthOps } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.56'
  const slug = 'fixture-lamp-window'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@fixture-lamp.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-lamp-owner',
    tenantName: 'Fixture lamp window',
    tenantSlug: slug,
    idempotencyKey: 'fixture-window-register',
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
    root: { props: { title: 'Fixture lamp window' } },
    content: [{ type: 'Hero', props: { id: 'intro', _v: 1, headline: 'Workshop lights', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })
  const lamp = (modelCode: string) => catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] }).id
  const spot = lamp('Spot A')
  const strip = lamp('Strip B')
  const panel = lamp('Panel C')
  expect(new Set([spot, strip, panel]).size).toBe(3)
  const buyerEmail = 'purchasing@fixtures.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const receipts = vi.spyOn(adapters.mail, 'sendMail')
  const inbox = () => rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list')
  const contacts = () => crmInquiries.listContacts(tenantId)
  const audits = () => growthOps.auditLedger.queryForTenant(tenantId).filter((row) => row.targetType === 'inquiry')
  const initial = {
    entryKind: 'PRODUCT_BUTTON',
    idempotencyKey: 'spot-question',
    productIds: [spot],
    message: 'Is Spot A available in white?',
    sourceSocialPostId: 'fixture-spot-post',
  }
  const addition = {
    entryKind: 'QUOTE_FORM',
    idempotencyKey: 'spot-and-strip',
    productIds: [spot, strip],
    requestedQuantity: 65,
    message: 'Please quote 65 units in total for Spot A and Strip B.',
    sourceSocialPostId: 'fixture-strip-post',
  }
  // The buyer mentions a quantity in prose here, without filling the optional numeric field.
  const separate = {
    entryKind: 'PRODUCT_BUTTON',
    idempotencyKey: 'panel-question',
    productIds: [panel],
    message: 'Can you supply 18 units of Panel C in blue?',
    sourceSocialPostId: 'fixture-panel-post',
  }
  async function submit(input: typeof initial | typeof addition, tier: 'NORMAL' | 'HIGH_INTENT', replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + domainHostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.19', 'cf-ipcountry': 'BE' },
        body: JSON.stringify({ buyerName: 'Example Buyer', buyerEmail, turnstileVerified: true, hasValidMxRecord: true, ...input }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: replay, status: 'NEW', intentTier: tier })
    return receipt.inquiryId
  }

  const firstId = await submit(initial, 'NORMAL')
  const [contact] = contacts()
  if (!contact) throw new Error('Expected the product inquiry to create a contact')
  expect(contacts()).toMatchObject([{ id: contact.id, email: buyerEmail, inquiryCount: 1 }])
  const common = { tenantId, buyerEmail, contactId: contact.id, buyerCountry: 'BE', status: 'NEW', firstRespondedAtIso: null }
  const first = { ...common, id: firstId, sourceSocialPostId: initial.sourceSocialPostId, createdAtIso: new Date(start).toISOString() }
  expect(await inbox()).toMatchObject([{ ...first, message: initial.message, productIds: [spot], intentTier: 'NORMAL', mergedSubmissionCount: 1 }])

  time = start + 10 * 60_000
  expect(await submit(addition, 'HIGH_INTENT')).toBe(firstId)
  const merged = await inbox()
  expect(merged).toMatchObject([
    {
      ...first,
      productIds: [spot, strip],
      mergedSubmissionCount: 2,
      intentTier: 'HIGH_INTENT',
      intentReasons: expect.arrayContaining(['specific_quantity', 'specific_product_interest', 'quote_or_cart_entry']),
    },
  ])
  const [conversation] = merged
  if (!conversation) throw new Error('Expected one open conversation')
  for (const message of [initial.message, addition.message]) expect(conversation.message.split(message)).toHaveLength(2)
  expect(contacts()).toStrictEqual([contact])

  // The supplement is just 1 ms old, but the original inquiry is already outside the merge window.
  time += 1
  const nextId = await submit(separate, 'NORMAL')
  expect(nextId).not.toBe(firstId)
  const rows = await inbox()
  expect(rows).toHaveLength(2)
  expect(rows.find((row) => row.id === firstId)).toStrictEqual(conversation)
  expect(rows.find((row) => row.id === nextId)).toMatchObject({
    ...common,
    id: nextId,
    createdAtIso: new Date(start + 600_001).toISOString(),
    sourceSocialPostId: separate.sourceSocialPostId,
    message: separate.message,
    productIds: [panel],
    mergedSubmissionCount: 1,
    intentTier: 'NORMAL',
    intentReasons: expect.not.arrayContaining(['specific_quantity']),
  })
  expect(contacts()).toStrictEqual([{ ...contact, inquiryCount: 2 }])
  expect(await submit(initial, 'HIGH_INTENT', true)).toBe(firstId)
  expect(await submit(addition, 'HIGH_INTENT', true)).toBe(firstId)
  expect(await inbox()).toStrictEqual(rows)
  expect(contacts()).toStrictEqual([{ ...contact, inquiryCount: 2 }])
  const event = {
    tenantId,
    action: 'inquiry.submitted',
    actorKind: 'BUYER',
    safeMetadata: { entryKind: 'PRODUCT_BUTTON', intentTier: 'NORMAL', syntheticProbe: false },
  }
  expect(audits()).toMatchObject([
    { ...event, targetId: firstId },
    { ...event, targetId: nextId },
  ])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(receipts).toHaveBeenCalledTimes(3)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(network).not.toHaveBeenCalled()
})
