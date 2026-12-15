// G4-01 × G3-02 × D2-07. One contact, two product conversations. Use the
// local Worker and merchant RPCs; never write visit or inquiry counters here.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('同人直访后从社媒另询一款：交叉补充不改首笔归属，旧单滚出七日后周报只计社媒新单', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected external or model call')
  })
  vi.stubGlobal('fetch', offline)
  const firstAt = '2026-12-13T15:00:00.000Z'
  const nextAt = '2026-12-14T11:00:00.000Z'
  let time = Date.parse(firstAt)
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { adapters, catalogFacts, tenancy, crmInquiries, modelGateway } = cluster.runtime
  expect(adapters.edgeKv.impl).toBe('builtin')
  expect(adapters.mail.sandbox).toBe(true)
  vi.spyOn(modelGateway, 'invoke').mockImplementation(offline)
  const ip = '192.0.2.89'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@fixture-week.example.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-week-owner',
    tenantSlug: 'fixture-week',
    tenantName: 'Fixture Week',
    idempotencyKey: 'fixture-week-owner',
  })
  const tenantId = tenant.id
  const hostname = 'fixture-week.sites.neutral-host.test'
  await adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'fixture-week', storagePrefix: 'fixture-week/' })
  const buyerEmail = 'buyer@lamp-orders.example.test'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  async function rpc<T>(name: 'analytics.weeklyDigest' | 'inquiries.list') {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(response.status, name).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: T }
    expect(result.ok, name).toBe(true)
    return result.data
  }
  async function count(total: number, social: number) {
    const digest = await rpc<unknown>('analytics.weeklyDigest')
    expect(digest).toMatchObject({ tenantId, totalInquiries: total, socialAttributedInquiries: social, totalVisits: 0, socialAttributedVisits: 0 })
  }
  const list = () => rpc<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list')
  const product = (modelCode: string) => catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] }).id
  const desk = product('Desk-A')
  const wall = product('Wall-B')
  expect(wall).not.toBe(desk)
  const quote = { entryKind: 'QUOTE_FORM', buyerName: 'Fixture Buyer', buyerEmail, turnstileVerified: true, hasValidMxRecord: true }
  const direct = {
    idempotencyKey: 'desk-direct',
    message: 'Please quote the desk lamp in black.',
    productIds: [desk],
    landingPath: '/en/desk',
    requestedQuantity: 24,
  }
  const referral = {
    idempotencyKey: 'wall-social',
    message: 'What is your lead time for this wall lamp?',
    productIds: [wall],
    landingPath: '/en/wall?source=demo#quote',
    requestedQuantity: 60,
    sourceSocialPostId: 'fixture-wall-feature',
    utmSource: 'wall_showcase',
  }
  async function submit(fields: Record<string, unknown>, replay = false) {
    const response = await cluster.fetch(
      new Request('https://' + hostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.57' },
        body: JSON.stringify({ ...quote, ...fields }),
      }),
    )
    expect(response.status).toBe(replay ? 200 : 201)
    const receipt = (await response.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), status: 'NEW', deduplicated: replay })
    return receipt.inquiryId
  }
  await count(0, 0)
  const a = await submit(direct)
  const [original] = await list()
  if (!original) throw new Error('Direct inquiry not found')
  expect(original).toMatchObject({
    id: a,
    createdAtIso: firstAt,
    sourceSocialPostId: null,
    landingPath: '/en/desk',
    productIds: [desk],
    mergedSubmissionCount: 1,
  })
  expect(original.utmSource).toBeUndefined()
  await count(1, 0)
  time += 60_000
  expect(
    await submit({
      idempotencyKey: 'desk-social-followup',
      message: 'Is the black finish matte?',
      productIds: [desk],
      sourceSocialPostId: 'fixture-desk-feature',
      utmSource: 'desk_showcase',
      landingPath: '/en/desk-finish',
    }),
  ).toBe(a)
  const [merged] = await list()
  expect(merged).toMatchObject({ id: a, sourceSocialPostId: null, landingPath: '/en/desk', mergedSubmissionCount: 2 })
  expect(merged?.utmSource).toBeUndefined()
  await count(1, 0)
  time = Date.parse(nextAt)
  const b = await submit(referral)
  expect(b).not.toBe(a)
  const second = {
    id: b,
    contactId: original.contactId,
    createdAtIso: nextAt,
    productIds: [wall],
    sourceSocialPostId: referral.sourceSocialPostId,
    utmSource: referral.utmSource,
    landingPath: '/en/wall',
  }
  expect((await list()).find((row) => row.id === b)).toMatchObject({ ...second, mergedSubmissionCount: 1 })
  await count(2, 1)
  time += 60_000
  expect(
    await submit({ idempotencyKey: 'wall-direct-followup', message: 'Can this be fitted outdoors?', productIds: [wall], landingPath: '/en/installation' }),
  ).toBe(b)
  const conversations = await list()
  expect(conversations).toHaveLength(2)
  expect(conversations.find((row) => row.id === a)).toEqual(merged)
  expect(conversations.find((row) => row.id === b)).toMatchObject({ ...second, mergedSubmissionCount: 2 })
  expect(crmInquiries.listContacts(tenantId)).toMatchObject([{ id: original.contactId, inquiryCount: 2 }])
  await count(2, 1)
  // The seven-day counter rolls off the first creation date, not the entire
  // contact. Replaying its receipt must not bring that item back into this week.
  time = Date.parse('2026-12-19T23:59:59.999Z')
  await count(2, 1)
  time += 1
  await count(1, 1)
  expect(await submit(direct, true)).toBe(a)
  await count(1, 1)
  expect(await list()).toEqual(conversations)
  time = Date.parse('2026-12-21T00:00:00.000Z')
  await count(0, 0)
  expect(await list()).toEqual(conversations)
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(offline).not.toHaveBeenCalled()
})
