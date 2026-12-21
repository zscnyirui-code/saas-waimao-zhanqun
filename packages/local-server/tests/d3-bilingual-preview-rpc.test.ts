// D3-BILINGUAL-PREVIEW-RPC: Local synthetic merchant RPC locking test for Dot3 bilingual inquiry draft preview.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('inquiries.previewBilingualReply serves en and zh-CN previews from the same CRM Hub with L1 lock, audit, and strict boundaries', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in this fixture')
  })
  vi.stubGlobal('fetch', network)

  let time = Date.parse('2026-12-21T08:00:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(time) })
  const { tenancy, catalogFacts, growthOps, adapters } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)

  async function registerMerchant(email: string, userId: string, name: string, slug: string, ip: string) {
    const otp = await tenancy.requestLoginOtp({ email, ip })
    const registered = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      tenantName: name,
      tenantSlug: slug,
      idempotencyKey: `${slug}-register`,
      ip,
    })
    const token = randomUUID()
    cluster.registerAdminBearerToken(token, { tenantId: registered.tenant.id, userId: registered.owner.userId, locale: 'en' })
    return { tenant: registered.tenant, owner: registered.owner, token }
  }

  const merchantA = await registerMerchant('owner@alpha-light.example', 'alpha-owner', 'Alpha Lighting', 'alpha-light', '192.0.2.10')
  const merchantB = await registerMerchant('owner@beta-light.example', 'beta-owner', 'Beta Lighting', 'beta-light', '192.0.2.11')

  // Invite a read-only viewer into tenant A to verify inquiry.reply write permission enforcement
  const ownerCtxA = tenancy.switchTenantContext({
    userId: merchantA.owner.userId,
    targetTenantId: merchantA.tenant.id,
    requestId: 'setup-viewer-invite',
  })
  const viewerUserId = 'alpha-viewer'
  const viewerEmail = 'viewer@alpha-light.example'
  const viewerInvite = await tenancy.inviteMember(ownerCtxA, { email: viewerEmail, role: 'VIEWER' })
  await tenancy.acceptInvite({ inviteId: viewerInvite.id, userId: viewerUserId, email: viewerEmail })
  const viewerToken = randomUUID()
  cluster.registerAdminBearerToken(viewerToken, { tenantId: merchantA.tenant.id, userId: viewerUserId, locale: 'en' })

  async function rpc(token: string | null, name: string, body: unknown = {}, expectedStatus = 200) {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (token !== null) {
      headers.authorization = `Bearer ${token}`
    }
    const response = await cluster.fetch(
      new Request(`https://admin.platform.local/api/rpc/${name}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, `${name} status`).toBe(expectedStatus)
    const envelope = (await response.json()) as { ok: boolean; data?: unknown; error?: unknown }
    expect(envelope.ok, `${name} ok`).toBe(expectedStatus === 200)
    return envelope.ok ? envelope.data : envelope.error
  }

  const productA = catalogFacts.upsertProduct({
    tenantId: merchantA.tenant.id,
    modelCode: 'AL-100',
    categoryCode: 'lighting',
    variants: [],
  })
  const productB = catalogFacts.upsertProduct({
    tenantId: merchantB.tenant.id,
    modelCode: 'BL-200',
    categoryCode: 'lighting',
    variants: [],
  })

  async function createAndConfirmFact(
    tenantId: string,
    userId: string,
    token: string,
    subjectId: string,
    attributeKey: string,
    value: { t: 'number'; n: number; unit: string },
  ) {
    const candidate = await catalogFacts.createCandidateFact({
      tenantId,
      actor: { type: 'USER', id: userId },
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey,
      value,
      sourceKind: 'MERCHANT_INPUT',
    })
    await rpc(token, 'facts.confirm', { factId: candidate.id, confirmedAtIso: new Date(time).toISOString() })
    return candidate
  }

  const beamFact = await createAndConfirmFact(merchantA.tenant.id, merchantA.owner.userId, merchantA.token, productA.id, 'beam_angle', {
    t: 'number',
    n: 60,
    unit: 'deg',
  })
  const priceFact = await createAndConfirmFact(merchantA.tenant.id, merchantA.owner.userId, merchantA.token, productA.id, 'unit_price', {
    t: 'number',
    n: 18,
    unit: 'USD',
  })
  const leadFact = await createAndConfirmFact(merchantA.tenant.id, merchantA.owner.userId, merchantA.token, productA.id, 'lead_time_days', {
    t: 'number',
    n: 12,
    unit: 'days',
  })
  const unconfirmedFact = await catalogFacts.createCandidateFact({
    tenantId: merchantA.tenant.id,
    actor: { type: 'USER', id: merchantA.owner.userId },
    subjectType: 'PRODUCT',
    subjectId: productA.id,
    attributeKey: 'power_watts',
    value: { t: 'number', n: 150, unit: 'W' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const crossTenantFact = await createAndConfirmFact(merchantB.tenant.id, merchantB.owner.userId, merchantB.token, productB.id, 'beam_angle', {
    t: 'number',
    n: 90,
    unit: 'deg',
  })

  // Publish storefront site for tenant A and submit an inquiry
  const domainA = 'alpha-light.sites.neutral-host.test'
  const initialData: PageData = {
    root: { props: { title: 'Alpha Lighting' } },
    content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'AL-100', media: { kind: 'none' }, align: 'start' } }],
  }
  await rpc(merchantA.token, 'editor.createPage', { pageId: randomUUID(), pageType: 'HOME', route: '/', locale: 'en', initialData })
  await rpc(merchantA.token, 'site.compileAndPublish', { domainHostname: domainA, industry: 'lighting' })

  const inquiryResp = await cluster.fetch(
    new Request(`https://${domainA}/_api/inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.40', 'cf-ipcountry': 'DE' },
      body: JSON.stringify({
        buyerName: 'Elena Buyer',
        buyerEmail: 'elena@buyer.example',
        message: 'Please share the beam angle, unit price, and lead time for AL-100.',
        productIds: [productA.id],
        idempotencyKey: 'al-100-bilingual-preview',
        entryKind: 'CONTACT_FORM',
        turnstileVerified: true,
        hasValidMxRecord: true,
      }),
    }),
  )
  expect(inquiryResp.status).toBe(201)
  const { inquiryId } = (await inquiryResp.json()) as { inquiryId: string }

  const inboxBefore = await rpc(merchantA.token, 'inquiries.list')
  expect(inboxBefore).toMatchObject([{ id: inquiryId, tenantId: merchantA.tenant.id, status: 'NEW', firstRespondedAtIso: null }])

  const sendSpy = vi.spyOn(adapters.mail, 'sendMail')
  const referencedFactIds = [beamFact.id, priceFact.id, leadFact.id]

  const bilingualAudits = () => growthOps.auditLedger.queryForTenant(merchantA.tenant.id).filter((entry) => entry.action === 'inquiry.bilingual_reply_drafted')
  const legacyAudits = () => growthOps.auditLedger.queryForTenant(merchantA.tenant.id).filter((entry) => entry.action === 'inquiry.reply_drafted')

  // Legacy English RPC still works identically with commercial pending placeholders
  const legacyDraft = (await rpc(merchantA.token, 'inquiries.draftReply', {
    inquiryId,
    referencedFactIds,
    templateBody: 'The unit price is USD 99 and lead time is 30 days.',
  })) as { draftText: string }
  expect(legacyDraft.draftText).toContain('Dear Elena Buyer,')
  expect(legacyDraft.draftText).toContain('The unit price is [PRICE] and lead time is [LEAD_TIME].')
  expect(legacyDraft.draftText).toContain('- beam_angle: 60 deg')
  expect(legacyDraft.draftText).toContain('- unit_price: 18 USD')
  expect(legacyDraft.draftText).toContain('- lead_time_days: 12 days')
  expect(legacyAudits()).toHaveLength(1)
  expect(bilingualAudits()).toHaveLength(0)

  // Sequential bilingual previews: en then zh-CN
  time += 1_000
  const enPreview = (await rpc(merchantA.token, 'inquiries.previewBilingualReply', {
    inquiryId,
    referencedFactIds,
    targetLocale: 'en',
  })) as {
    autonomyLockedAtL1: boolean
    autoSent: boolean
    buyerLocale: string
    buyerDraftText: string
    merchantChineseReference: string
    attachedVerifiedItems: unknown[]
  }
  expect(enPreview).toMatchObject({
    autonomyLockedAtL1: true,
    autoSent: false,
    buyerLocale: 'en',
    attachedVerifiedItems: [],
  })
  expect(enPreview.buyerDraftText).toContain('Dear Elena Buyer,')
  expect(enPreview.buyerDraftText).toContain('- beam_angle: 60 deg')
  expect(enPreview.buyerDraftText).toContain('- unit_price: 18 USD')
  expect(enPreview.buyerDraftText).toContain('- lead_time_days: 12 days')
  expect(enPreview.merchantChineseReference).toContain('尊敬的 Elena Buyer')
  expect(enPreview.merchantChineseReference).toContain('- beam_angle：60 deg')
  expect(enPreview.merchantChineseReference).toContain('- unit_price：18 USD')
  expect(enPreview.merchantChineseReference).toContain('- lead_time_days：12 days')
  expect(bilingualAudits()).toHaveLength(1)

  time += 1_000
  const zhPreview = (await rpc(merchantA.token, 'inquiries.previewBilingualReply', {
    inquiryId,
    referencedFactIds,
    targetLocale: 'zh-CN',
  })) as typeof enPreview
  expect(zhPreview).toMatchObject({
    autonomyLockedAtL1: true,
    autoSent: false,
    buyerLocale: 'zh-CN',
    attachedVerifiedItems: [],
  })
  expect(zhPreview.buyerDraftText).toContain('您好 Elena Buyer：')
  expect(zhPreview.buyerDraftText).toContain('- beam_angle: 60 deg')
  expect(zhPreview.buyerDraftText).toContain('- unit_price: 18 USD')
  expect(zhPreview.buyerDraftText).toContain('- lead_time_days: 12 days')
  expect(zhPreview.merchantChineseReference).toContain('尊敬的 Elena Buyer')
  expect(zhPreview.merchantChineseReference).toContain('- beam_angle：60 deg')
  expect(zhPreview.merchantChineseReference).toContain('- unit_price：18 USD')
  expect(zhPreview.merchantChineseReference).toContain('- lead_time_days：12 days')

  expect(bilingualAudits()).toMatchObject([
    {
      tenantId: merchantA.tenant.id,
      actorId: merchantA.owner.userId,
      targetType: 'inquiry',
      targetId: inquiryId,
      safeMetadata: { buyerLocale: 'en', referencedFactIds, attachedVerifiedIds: [] },
    },
    {
      tenantId: merchantA.tenant.id,
      actorId: merchantA.owner.userId,
      targetType: 'inquiry',
      targetId: inquiryId,
      safeMetadata: { buyerLocale: 'zh-CN', referencedFactIds, attachedVerifiedIds: [] },
    },
  ])

  // Original inquiry, status, firstRespondedAtIso unchanged; no mail sent
  expect(await rpc(merchantA.token, 'inquiries.list')).toStrictEqual(inboxBefore)
  expect(sendSpy).not.toHaveBeenCalled()

  // Boundary checks: auth, cross-tenant, RBAC, locale, unconfirmed/cross-tenant facts, disallowed fields
  const auditCountBeforeErrors = bilingualAudits().length

  expect(await rpc(null, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'en' }, 401)).toMatchObject({
    code: 'unauthenticated',
  })
  expect(
    await rpc(merchantB.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds: [crossTenantFact.id], targetLocale: 'en' }, 404),
  ).toMatchObject({ code: 'not_found' })
  expect(await rpc(viewerToken, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'en' }, 403)).toMatchObject({
    code: 'forbidden',
  })

  expect(await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'zh-TW' }, 422)).toMatchObject({
    code: 'validation_failed',
  })
  expect(await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'es' }, 422)).toMatchObject({
    code: 'validation_failed',
  })
  expect(await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds }, 422)).toMatchObject({
    code: 'validation_failed',
  })

  expect(
    await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds: [unconfirmedFact.id], targetLocale: 'en' }, 422),
  ).toMatchObject({ code: 'fact_unconfirmed' })
  expect(
    await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds: [crossTenantFact.id], targetLocale: 'en' }, 422),
  ).toMatchObject({ code: 'fact_unconfirmed' })

  // Reject free templates, attachments, or send flags
  expect(
    await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'en', templateBody: 'custom template' }, 400),
  ).toMatchObject({ code: 'invalid_input' })
  expect(
    await rpc(
      merchantA.token,
      'inquiries.previewBilingualReply',
      {
        inquiryId,
        referencedFactIds,
        targetLocale: 'en',
        requestedAttachments: [{ id: 'att-1', kind: 'DATASHEET', label: 'Spec', verified: true }],
      },
      400,
    ),
  ).toMatchObject({ code: 'invalid_input' })
  expect(
    await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds, targetLocale: 'en', autoSend: true }, 400),
  ).toMatchObject({ code: 'invalid_input' })
  expect(await rpc(merchantA.token, 'inquiries.previewBilingualReply', { inquiryId, referencedFactIds: 'bad', targetLocale: 'en' }, 400)).toMatchObject({
    code: 'invalid_input',
  })

  // None of the rejected requests wrote audit logs, modified the inquiry, or sent mail
  expect(bilingualAudits()).toHaveLength(auditCountBeforeErrors)
  expect(legacyAudits()).toHaveLength(1)
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(await rpc(merchantA.token, 'inquiries.list')).toStrictEqual(inboxBefore)
  expect(sendSpy).not.toHaveBeenCalled()
})
