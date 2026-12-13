// D1 → D3 / B2-11. Real in-process Worker and merchant RPCs, with a local mailbox and in-memory facts/CRM.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('the merchant re-drafts the same buyer inquiry against the corrected product fact without sending a reply', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in this fixture')
  })
  vi.stubGlobal('fetch', network)
  let time = Date.parse('2026-12-13T08:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, catalogFacts, growthOps, adapters } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)

  const ip = '192.0.2.75'
  const slug = 'sample-luminaire'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@lighting.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sample-luminaire-owner',
    tenantName: 'Sample Luminaire',
    tenantSlug: slug,
    idempotencyKey: 'sample-luminaire-register',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId, locale: 'en' })
  async function rpc(name: string, body: unknown = {}, expectedStatus = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, name).toBe(expectedStatus)
    const envelope = (await response.json()) as { ok: boolean; data?: unknown; error?: unknown }
    expect(envelope.ok, name).toBe(expectedStatus === 200)
    return envelope.ok ? envelope.data : envelope.error
  }

  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Sample Spot', categoryCode: 'lighting', variants: [] })
  const reader = catalogFacts.readerForTenant(tenantId)
  const propose = (degrees: number) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor: { type: 'USER', id: userId },
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'beam_angle',
      value: { t: 'number', n: degrees, unit: 'deg' },
      sourceKind: 'MERCHANT_INPUT',
    })
  async function confirm(factId: string, supersededFactId: string | null) {
    const confirmedAtIso = new Date(time).toISOString()
    expect(await rpc('facts.confirm', { factId, confirmedAtIso })).toMatchObject({
      confirmed: { id: factId, subjectId: product.id, attributeKey: 'beam_angle', status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso },
      supersededFactId,
    })
  }
  const original = await propose(60)
  await confirm(original.id, null)

  const domainHostname = slug + '.sites.neutral-host.test'
  const initialData: PageData = {
    root: { props: { title: 'Sample Luminaire' } },
    content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Sample Spot', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc('editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  expect(await rpc('site.compileAndPublish', { domainHostname, industry: 'lighting' })).toMatchObject({ domainHostname })

  const buyer = {
    buyerName: 'Example Buyer',
    buyerEmail: 'sourcing@buyer.example',
    message: 'Could you confirm the beam angle of the Sample Spot?',
    productIds: [product.id],
  }
  const response = await cluster.fetch(
    new Request('https://' + domainHostname + '/_api/inquiry', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.27', 'cf-ipcountry': 'SE' },
      body: JSON.stringify({
        ...buyer,
        idempotencyKey: 'sample-spot-spec-inquiry',
        entryKind: 'CONTACT_FORM',
        turnstileVerified: true,
        hasValidMxRecord: true,
      }),
    }),
  )
  expect(response.status).toBe(201)
  const receipt = (await response.json()) as { inquiryId: string }
  expect(receipt).toMatchObject({ inquiryId: expect.any(String), deduplicated: false, status: 'NEW' })
  const { inquiryId } = receipt
  const inbox = await rpc('inquiries.list')
  expect(inbox).toMatchObject([{ ...buyer, id: inquiryId, tenantId, mergedSubmissionCount: 1, status: 'NEW', firstRespondedAtIso: null }])

  // Only submission may produce a sandbox notification. A draft is not a first response.
  const send = vi.spyOn(adapters.mail, 'sendMail')
  const draft = (factId: string, status = 200) =>
    rpc(
      'inquiries.draftReply',
      {
        inquiryId,
        referencedFactIds: [factId],
        templateBody: 'Thank you for asking about the Sample Spot.',
      },
      status,
    )
  const drafts = () => growthOps.auditLedger.queryForTenant(tenantId).filter((entry) => entry.action === 'inquiry.reply_drafted')
  const audit = (id: string) => ({ tenantId, actorId: userId, targetType: 'inquiry', targetId: inquiryId, safeMetadata: { referencedFactIds: [id] } })
  async function checkDraft(id: string, expected: string, other: string) {
    const result = await draft(id)
    expect(result).toMatchObject({ draftText: expect.stringContaining('Dear ' + buyer.buyerName + ',') })
    if (!result || typeof result !== 'object' || !('draftText' in result) || typeof result.draftText !== 'string') throw new Error('Expected a text draft')
    expect(result.draftText.split('\n').filter((line) => line.startsWith('- '))).toStrictEqual(['- beam_angle: ' + expected])
    expect(result.draftText).not.toContain(other)
    expect(await rpc('inquiries.list')).toStrictEqual(inbox)
  }
  await checkDraft(original.id, '60 deg', '90 deg')
  expect(drafts()).toMatchObject([audit(original.id)])

  time += 60_000
  const correction = await propose(90)
  expect(correction.id).not.toBe(original.id)
  expect(await reader.confirmedFor('PRODUCT', product.id)).toMatchObject([{ id: original.id }])
  await confirm(correction.id, original.id)
  expect(await reader.confirmedFor('PRODUCT', product.id)).toMatchObject([{ id: correction.id }])

  // Same reference from the open conversation, now superseded. It must not create a draft event.
  expect(await draft(original.id, 422)).toMatchObject({ code: 'fact_unconfirmed' })
  expect(drafts()).toMatchObject([audit(original.id)])
  await checkDraft(correction.id, '90 deg', '60 deg')
  expect(drafts()).toMatchObject([audit(original.id), audit(correction.id)])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(send).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
