// D3-01 / D3-06 / D3-08 / C5-03. Exercise the existing, offline runtime CRM and catalog reader.
import { type FactValue, formatFactValue, type SiteLocale } from '@platform/core'
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const values: readonly [string, FactValue][] = [
  ['luminous_flux', { t: 'number', n: 1234.56789, unit: 'lm' }],
  ['tolerance', { t: 'number', n: 5e-7, unit: 'mm' }],
  ['working_range', { t: 'range', min: 110.125, max: 220.625, unit: 'V' }],
  ['sample_day', { t: 'date', date: '2032-02-29' }],
  ['dimmable', { t: 'boolean', b: true }],
  ['finish_label', { t: 'text', text: 'Matte 1234.50 / Weiß' }],
]
const sheet = { id: 'spec-sheet', kind: 'DATASHEET', label: 'synthetic-sheet.pdf' } as const
const pending = { id: 'review', kind: 'CERTIFICATE', label: 'not-confirmed.pdf' } as const
const de = 'Guten Tag, bitte bestätigen Sie die technischen Daten für unsere Leuchten.'
const buyerLines = (text: string) => text.split('\n').filter((line) => line.startsWith('- '))
const expected = (locale: SiteLocale) => values.map(([key, value]) => `- ${key}: ${formatFactValue(value, locale)}`)

async function fixture(message: string) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected network, model or delivery call')
  })
  vi.stubGlobal('fetch', offline)
  let time = Date.parse('2031-02-03T08:00:00Z')
  const now = () => new Date(time)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, crmInquiries: crm, catalogFacts, growthOps, adapters, wallet } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  const audit = growthOps.auditLedger
  const hub = createNotificationsAndCrmProHub({
    crm,
    now,
    audit,
    mail: adapters.mail,
    factsForTenant: (t) => catalogFacts.readerForTenant(t),
    walletForTenant: (t) => wallet.gateForTenant(t),
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })
  const ip = '192.0.2.91'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@draft.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-owner',
    tenantName: 'Synthetic Lighting',
    tenantSlug: 'bilingual-draft',
    idempotencyKey: 'fixture-registration',
    ip,
  })
  const tenantId = tenant.id
  const context = (userId: string) => tenancy.switchTenantContext({ targetTenantId: tenantId, userId, requestId: 'draft-' + userId })
  const merchant = context(owner.userId)
  const email = 'viewer@draft.example'
  const invitation = await tenancy.inviteMember(merchant, { email, role: 'VIEWER' })
  await tenancy.acceptInvite({ inviteId: invitation.id, userId: 'fixture-viewer', email })
  const viewer = context('fixture-viewer')
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk Sample', categoryCode: 'lighting', variants: [] })
  const actor = { type: 'USER', id: merchant.userId } as const
  const propose = (attributeKey: string, value: FactValue, validUntil?: string) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey,
      value,
      sourceKind: 'MERCHANT_INPUT',
      validUntil,
    })
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: now().toISOString() })
  const ids: string[] = []
  for (const [key, value] of values) {
    const candidate = await propose(key, value)
    const { confirmed } = await confirm(candidate.id)
    expect(confirmed).toMatchObject({ attributeKey: key, status: 'CONFIRMED', value })
    ids.push(confirmed.id)
  }
  const unconfirmed = await propose('fixture_pending', { t: 'number', n: 42 })
  const expiring = await propose('fixture_temporary', { t: 'boolean', b: false }, '2031-02-04')
  await confirm(expiring.id)
  const reader = catalogFacts.readerForTenant(tenantId)
  const before = structuredClone(await reader.getMany(ids))
  const buyerEmail = 'buyer@sample.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const { inquiry } = await crm.submitInquiry({
    tenantId,
    idempotencyKey: 'sample-intake',
    entryKind: 'CONTACT_FORM',
    buyerEmail,
    buyerName: 'Alex',
    productIds: [product.id],
    message,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.91',
    resolvedCountryCode: 'DE',
  })
  expect(inquiry).toMatchObject({ status: 'NEW', firstRespondedAtIso: null })
  const send = vi.spyOn(adapters.mail, 'sendMail').mockImplementation(offline)
  const draft = (targetLocale?: SiteLocale, referencedFactIds = ids, ctx = merchant) => {
    time += 1000
    return hub.draftBilingualReplyWithAttachments(ctx, {
      inquiryId: inquiry.id,
      referencedFactIds,
      ...(targetLocale ? { targetLocale } : {}),
      requestedAttachments: [
        { ...sheet, verified: true },
        { ...pending, verified: false },
      ],
    })
  }
  const checks = async (locales: SiteLocale[]) => {
    const events = audit.queryForTenant(tenantId).filter((e) => e.action === 'inquiry.bilingual_reply_drafted')
    expect(events).toMatchObject(
      locales.map((buyerLocale) => ({
        actorId: merchant.userId,
        targetId: inquiry.id,
        safeMetadata: { buyerLocale, referencedFactIds: ids, attachedVerifiedIds: [sheet.id] },
      })),
    )
    for (const secret of [sheet.label, pending.label, 'Matte 1234.50', buyerEmail]) expect(JSON.stringify(events)).not.toContain(secret)
    expect(audit.verifyChainIntegrity().intact).toBe(true)
    expect(await reader.getMany(ids)).toStrictEqual(before)
    const current = crm.listMerchantInquiries(merchant, { includeSpam: true })
    expect(current).toStrictEqual([inquiry])
    expect(current[0]?.firstRespondedAtIso).toBeNull()
    expect(send).not.toHaveBeenCalled()
    expect(adapters.mail.listInboxForTenant(tenantId)).toHaveLength(0)
    expect(offline).not.toHaveBeenCalled()
  }
  const advance = () => {
    time = Date.parse('2031-02-04T08:00:00Z')
  }
  return { draft, checks, viewer, ids, unconfirmed, expiring, advance }
}
type Draft = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['draft']>>
function checkPair(draft: Draft, locale: SiteLocale) {
  expect(draft).toMatchObject({ buyerLocale: locale, autonomyLockedAtL1: true, autoSent: false })
  expect(draft.attachedVerifiedItems).toStrictEqual([sheet])
  for (const text of [draft.buyerDraftText, draft.merchantChineseReference]) {
    expect(text).toContain(sheet.label)
    expect(text).not.toContain(pending.label)
  }
  const zh = values.map(([key, value]) => `- ${key}：${formatFactValue(value, 'zh-CN')}`).join('；')
  expect(draft.merchantChineseReference).toContain(zh)
  expect(buyerLines(draft.buyerDraftText)).toStrictEqual(expected(locale))
}

it('control: an ordinary English fallback keeps the confirmed values and prior draft intact', async () => {
  const { draft, checks } = await fixture('Please share the dimensions of your sample lamp.')
  const first = await draft()
  const original = structuredClone(first)
  const second = await draft('en')
  expect(first).toStrictEqual(original)
  expect(first.buyerDraftText).toContain('Dear Alex,')
  expect(buyerLines(first.buyerDraftText)[0]).toBe('- luminous_flux: 1,234.56789 lm')
  checkPair(first, 'en')
  checkPair(second, 'en')
  await checks(['en', 'en'])
})

it('control: still rejects a viewer and missing, unconfirmed or expired facts without another success audit', async () => {
  const { draft, checks, viewer, ids, unconfirmed, expiring, advance } = await fixture(de)
  const initial = await draft('en')
  checkPair(initial, 'en')
  await expect(draft('de', ids, viewer)).rejects.toMatchObject({ code: 'forbidden' })
  advance()
  for (const key of [unconfirmed.id, expiring.id, 'd3030914-0000-4000-8000-000000000099'])
    await expect(draft('fr', [...ids, key])).rejects.toMatchObject({ code: 'fact_unconfirmed' })
  await checks(['en'])
})

it('uses automatically detected German for every typed fact without rounding or rewriting free text', async () => {
  const { draft, checks } = await fixture(de)
  const result = await draft()
  expect(result.buyerLocale).toBe('de')
  expect(result.buyerDraftText).toContain('Guten Tag Alex,')
  await checks(['de'])
  checkPair(result, 'de')
  expect(buyerLines(result.buyerDraftText)).toEqual(
    expect.arrayContaining([
      '- luminous_flux: 1.234,56789 lm',
      '- tolerance: 0,0000005 mm',
      '- working_range: 110,125–220,625 V',
      '- dimmable: Ja',
      '- finish_label: Matte 1234.50 / Weiß',
    ]),
  )
})

it.each(['fr', 'ar'] as const)(
  'explicit %s overrides German on the same inquiry, without changing either the English draft or the Chinese reference',
  async (locale) => {
    const { draft, checks } = await fixture(de)
    const original = await draft('en')
    const snapshot = structuredClone(original)
    const localized = await draft(locale)
    expect(original).toStrictEqual(snapshot)
    expect(localized.merchantChineseReference).toBe(original.merchantChineseReference)
    expect(localized.buyerDraftText).toContain(locale === 'fr' ? 'Bonjour Alex' : 'مرحباً Alex')
    await checks(['en', locale])
    checkPair(localized, locale)
  },
)
