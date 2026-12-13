// D3-01/06/08: the in-process hub consumes caller-supplied verification flags.
// No file upload, document verification, persisted mail or delivery is implied.
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const sheet = { id: 'sheet-1', kind: 'DATASHEET', label: 'fixture-spec.pdf' } as const
const report = { id: 'cert-1', kind: 'CERTIFICATE', label: 'fixture-review.pdf' } as const
const photo = { id: 'image-1', kind: 'REAL_PHOTO', label: 'fixture-light.jpg' } as const

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected external call')
  })
  vi.stubGlobal('fetch', offline)
  let clock = Date.parse('2030-01-10T11:30:00Z')
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  const { crmInquiries: crm, growthOps, tenancy, adapters, wallet, catalogFacts } = runtime
  const { mail } = adapters
  expect(mail.sandbox).toBe(true)
  const audit = growthOps.auditLedger
  const hub = createNotificationsAndCrmProHub({
    crm,
    audit,
    mail,
    now,
    factsForTenant: (id) => catalogFacts.readerForTenant(id),
    walletForTenant: (id) => wallet.gateForTenant(id),
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })

  async function register(key: string, ip: string) {
    const otp = await tenancy.requestLoginOtp({ email: key + '@merchant.example', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-' + key,
      tenantName: 'Lighting ' + key,
      tenantSlug: 'lighting-' + key,
      idempotencyKey: 'register-' + key,
      ip,
    })
    return tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: 'draft-' + key })
  }

  const merchant = await register('alpha', '192.0.2.11')
  const { tenantId } = merchant
  const buyerEmail = 'buyer@procurement.example'
  await mail.addSuppression(tenantId, buyerEmail)
  const { inquiry } = await crm.submitInquiry({
    tenantId,
    idempotencyKey: 'fixture-intake',
    buyerName: 'Alex',
    buyerEmail,
    message: 'Hola, necesitamos la ficha técnica para 200 unidades.',
    productIds: [],
    entryKind: 'CONTACT_FORM',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.9',
    resolvedCountryCode: 'ES',
  })
  expect(inquiry).toMatchObject({ status: 'NEW', firstRespondedAtIso: null })
  const send = vi.spyOn(mail, 'sendMail').mockImplementation(offline)
  const events = (id: string) => audit.queryForTenant(id).filter((e) => e.action === 'inquiry.bilingual_reply_drafted')
  const draft = (ctx: typeof merchant, requestedAttachments?: Parameters<typeof hub.draftBilingualReplyWithAttachments>[1]['requestedAttachments']) => {
    clock += 1000
    return hub.draftBilingualReplyWithAttachments(ctx, {
      inquiryId: inquiry.id,
      referencedFactIds: [],
      ...(requestedAttachments ? { requestedAttachments } : {}),
    })
  }
  function checkNoDelivery() {
    expect(crm.listMerchantInquiries(merchant, { includeSpam: true })).toStrictEqual([inquiry])
    expect(audit.verifyChainIntegrity().intact).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect(offline).not.toHaveBeenCalled()
    expect(mail.listInboxForTenant(tenantId)).toHaveLength(0)
  }
  return { merchant, register, inquiry, draft, events, checkNoDelivery }
}

it('rebuilds both languages, the attachment list and the audit snapshot on each draft of the same inquiry', async () => {
  const { merchant, inquiry, draft, events, checkNoDelivery } = await fixture()
  const first = await draft(merchant, [
    { ...sheet, verified: true },
    { ...report, verified: true },
  ])
  const revised = await draft(merchant, [
    { ...report, verified: false },
    { ...photo, verified: true },
  ])
  const empty = await draft(merchant)

  // Check all three after the last draft so shared mutable snapshots cannot mask a regression.
  for (const [result, expected] of [
    [first, [sheet, report]],
    [revised, [photo]],
    [empty, []],
  ] as const) {
    expect(result).toMatchObject({ buyerLocale: 'es', autonomyLockedAtL1: true, autoSent: false })
    expect(result.attachedVerifiedItems).toStrictEqual(expected)
    expect(result.buyerDraftText).toContain('Hola Alex')
    expect(result.merchantChineseReference).toMatch(/[\u4e00-\u9fff]/)
    for (const item of [sheet, report, photo]) {
      const included = expected.some((entry) => entry.id === item.id)
      expect(result.buyerDraftText.includes(item.label)).toBe(included)
      expect(result.merchantChineseReference.includes(item.label)).toBe(included)
    }
  }

  const drafts = events(merchant.tenantId)
  expect(drafts).toMatchObject(
    [[sheet.id, report.id], [photo.id], []].map((attachedVerifiedIds) => ({
      actorId: merchant.userId,
      targetId: inquiry.id,
      safeMetadata: { attachedVerifiedIds },
    })),
  )
  for (const item of [sheet, report, photo]) expect(JSON.stringify(drafts)).not.toContain(item.label)
  checkNoDelivery()
})

it('denies another registered tenant the same inquiry without adding a draft to either audit history', async () => {
  const { merchant, register, draft, events, checkNoDelivery } = await fixture()
  const other = await register('beta', '192.0.2.12')
  expect(other.tenantId).not.toBe(merchant.tenantId)
  const attachments = [{ ...sheet, verified: true }]
  const original = await draft(merchant, attachments)
  expect(original.attachedVerifiedItems).toStrictEqual([sheet])
  await expect(draft(other, attachments)).rejects.toMatchObject({ code: 'not_found' })
  expect(events(merchant.tenantId)).toHaveLength(1)
  expect(events(other.tenantId)).toHaveLength(0)
  checkNoDelivery()
})
