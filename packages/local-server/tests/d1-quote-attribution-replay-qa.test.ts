// D1-05/06/10: explicit JSON Worker requests → in-memory CRM → merchant RPC.
// No browser, real verification provider, outbound mail or database persistence.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the first quantity and attribution together per buyer when interleaved quote retries carry different values', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn((): never => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T09:00:00Z') })
  const { tenancy, siteEngine, catalogFacts, adapters, crmInquiries } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.70'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@quotes.example.test', ip })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'quote-owner',
    tenantSlug: 'quote-lamps',
    tenantName: 'Fixture lamps',
    idempotencyKey: 'quote-registration',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  const host = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
  await siteEngine.publishStaticRelease({
    tenantId,
    releaseId: 'quote-replay',
    trustLevel: 'T0',
    files: { 'index.html': { content: 'Fixture lamps', contentType: 'text/html' } },
  })
  const lamp = catalogFacts.upsertProduct({ tenantId, modelCode: 'DESK-A', categoryCode: 'lighting', variants: [] })
  const a = { buyerEmail: 'amy@quotes.example.test', idempotencyKey: 'quote-amy', buyerName: 'Amy' }
  const b = { buyerEmail: 'ben@quotes.example.test', idempotencyKey: 'quote-ben', buyerName: 'Ben' }
  const spring = { requestedQuantity: 37, utmSource: 'newsletter', landingPath: '/en/desk', sourceSocialPostId: 'spring-desk' }
  const autumn = { requestedQuantity: 84, utmSource: 'catalogue', landingPath: '/de/desk', sourceSocialPostId: 'autumn-desk' }
  for (const buyer of [a, b]) await adapters.mail.addSuppression(tenantId, buyer.buyerEmail)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const message = 'Please quote the desk lamp in white.'

  async function submit(buyer: typeof a, fields: typeof spring, replay: boolean) {
    const response = await cluster.fetch(
      new Request('https://' + host + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.29' },
        body: JSON.stringify({
          ...buyer,
          ...fields,
          landingPath: fields.landingPath + '?campaign=fixture#quote',
          entryKind: 'QUOTE_FORM',
          productIds: [lamp.id],
          message,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: replay, status: 'NEW', intentTier: 'HIGH_INTENT' })
    return receipt.inquiryId
  }

  const first = await submit(a, spring, false)
  const second = await submit(b, autumn, false)
  expect(first).not.toBe(second)
  async function checkInbox() {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/inquiries.list', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(response.status).toBe(200)
    const { ok, data } = (await response.json()) as { ok: boolean; data: ReturnType<typeof crmInquiries.listMerchantInquiries> }
    expect(ok).toBe(true)
    expect(data).toHaveLength(2)
    for (const [id, buyer, original] of [
      [first, a, spring],
      [second, b, autumn],
    ] as const) {
      expect(data.find((row) => row.id === id)).toMatchObject({
        ...original,
        buyerEmail: buyer.buyerEmail,
        productIds: [lamp.id],
        mergedSubmissionCount: 1,
        intentTier: 'HIGH_INTENT',
        intentReasons: expect.arrayContaining(['specific_quantity', 'specific_product_interest']),
        message,
      })
    }
  }

  await checkInbox()
  // Each stale retry contains the other quote's complete attribution and quantity.
  expect(await submit(a, autumn, true)).toBe(first)
  await checkInbox()
  expect(await submit(b, spring, true)).toBe(second)
  await checkInbox()
  expect(mail).toHaveBeenCalledTimes(2)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(external).not.toHaveBeenCalled()
})
