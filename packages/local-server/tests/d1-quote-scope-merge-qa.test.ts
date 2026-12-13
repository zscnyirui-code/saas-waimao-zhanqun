// D1-06/10, D2-07, #847. New submissions in one open conversation, not retries.
// Local in-memory Worker and merchant RPC; no browser, database or outbound delivery.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('updates the desk quantity only for that product, then removes the scalar when a second product joins the conversation', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn((): never => {
    throw new Error('Unexpected external network request')
  })
  vi.stubGlobal('fetch', external)
  let time = Date.parse('2026-12-13T11:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, adapters, siteEngine, catalogFacts, crmInquiries } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.43'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@lighting.example.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-scope-owner',
    tenantSlug: 'scope-lamps',
    tenantName: 'Fixture lights',
    idempotencyKey: 'register-lamps',
  })
  const tenantId = tenant.id
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, tenant.slug)
  await siteEngine.publishStaticRelease({
    tenantId,
    releaseId: 'scope-lamps-release',
    trustLevel: 'T0',
    files: { 'index.html': { content: 'Fixture lights', contentType: 'text/html' } },
  })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  const product = (modelCode: string) => catalogFacts.upsertProduct({ tenantId, modelCode, variants: [], categoryCode: 'lighting' }).id
  const desk = product('Desk lamp')
  const clip = product('Clip lamp')
  expect(desk).not.toBe(clip)
  const buyerEmail = 'buyer@lamp-orders.example.test'
  await adapters.mail.addSuppression(tenantId, buyerEmail)

  const sequence = [
    { message: 'Please quote the desk lamp.', productIds: [desk], requestedQuantity: 18, expected: 18 },
    { message: 'We need more desk lamps.', productIds: [desk], requestedQuantity: 34, expected: 34 },
    { message: 'Can you split delivery between offices?', productIds: [], requestedQuantity: 6, expected: 34 },
    { message: 'Please also quote the clip lamp.', productIds: [clip], requestedQuantity: 8, expected: undefined },
  ]
  let conversation: string | undefined
  for (const [index, step] of sequence.entries()) {
    time += 30_000
    const submission = await cluster.fetch(
      new Request('https://' + hostname + '/_api/inquiry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.32' },
        body: JSON.stringify({
          idempotencyKey: 'supplement-' + index,
          buyerName: 'Fixture buyer',
          buyerEmail,
          entryKind: 'QUOTE_FORM',
          message: step.message,
          productIds: step.productIds,
          requestedQuantity: step.requestedQuantity,
          turnstileVerified: true,
          hasValidMxRecord: true,
        }),
      }),
    )
    expect(submission.status).toBe(201)
    const receipt = (await submission.json()) as { inquiryId: string }
    expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: false, status: 'NEW' })
    conversation ??= receipt.inquiryId
    expect(receipt.inquiryId).toBe(conversation)

    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/inquiries.list', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(response.status).toBe(200)
    const envelope = (await response.json()) as { ok: boolean; data: ReturnType<typeof crmInquiries.listMerchantInquiries> }
    expect(envelope.ok).toBe(true)
    expect(envelope.data).toHaveLength(1)
    const [row] = envelope.data
    if (!row) throw new Error('Expected a merchant inquiry')
    expect(row).toMatchObject({
      id: conversation,
      buyerEmail,
      mergedSubmissionCount: index + 1,
      productIds: index === 3 ? [desk, clip] : [desk],
      intentReasons: expect.arrayContaining(['specific_quantity']),
    })
    for (const prior of sequence.slice(0, index + 1)) expect(row.message.split(prior.message)).toHaveLength(2)
    if (step.expected === undefined) expect(row).not.toHaveProperty('requestedQuantity')
    else expect(row.requestedQuantity).toBe(step.expected)
  }
  expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
  expect(external).not.toHaveBeenCalled()
})
