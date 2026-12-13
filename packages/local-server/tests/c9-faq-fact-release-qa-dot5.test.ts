// C9-02/04 and B2-03. Exercise the FAQ's visible microdata and local search documents,
// not Product JSON-LD or a search engine. All records, funding and KYB are synthetic.
import { randomUUID } from 'node:crypto'
import { fromMajor } from '@platform/core'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'faq-lighting.sites.neutral-host.test'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const copy = {
  en: {
    route: '/faq',
    title: 'Desk lamp questions',
    question: 'What is the rated power?',
    pending: 'Please ask for the specification.',
    otherQuestion: 'How can I request a sample?',
    otherAnswer: 'Send us the model name.',
  },
  'zh-CN': {
    route: '/zh-CN/faq',
    title: '台灯常见问题',
    question: '这款台灯的额定功率是多少？',
    pending: '请联系我们索取规格。',
    otherQuestion: '如何申请样品？',
    otherAnswer: '请提供产品型号。',
  },
}

function faq(locale: Locale, factId?: string): PageData {
  const { title, question, pending, otherQuestion, otherAnswer } = copy[locale]
  // The merchant enters a reference alone as the first rich-text answer, never a literal power.
  const item = (question: string, inline: { text: string } | { $fact: string }) => ({
    question,
    answer: { blocks: [{ type: 'p', children: [inline] }] },
  })
  const items = [item(question, factId ? { $fact: factId } : { text: pending }), item(otherQuestion, { text: otherAnswer })]
  return { root: { props: { title } }, content: [{ type: 'Faq', props: { id: 'lamp-questions', items } }] }
}

function inspect(html: string, index: string, locale: Locale, pageId: string, confirmed: boolean) {
  const { title, route, question, pending, otherQuestion, otherAnswer } = copy[locale]
  const answer = confirmed ? '48 W' : pending
  expect(html).toContain('<html lang="' + locale + '"')
  expect(html.match(/itemtype="https:\/\/schema\.org\/FAQPage"/g)).toHaveLength(1)
  const main = html.match(/<main\b[^>]*itemscope[^>]*itemtype="https:\/\/schema\.org\/FAQPage"[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  const details = main.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? []
  expect(details).toHaveLength(2)
  // Scope each annotation to the actual disclosure shown to the buyer.
  for (const [i, name, text] of [
    [0, question, answer],
    [1, otherQuestion, otherAnswer],
  ] as const) {
    const block = details[i] ?? ''
    expect(block).toMatch(/^<details\b[^>]*itemprop="mainEntity"[^>]*itemscope[^>]*itemtype="https:\/\/schema\.org\/Question"/)
    expect(block.match(/<summary\b[^>]*itemprop="name"[^>]*>([^<]+)<\/summary>/)?.[1]).toBe(name)
    const accepted =
      block.match(/<div\b[^>]*itemprop="acceptedAnswer"[^>]*itemscope[^>]*itemtype="https:\/\/schema\.org\/Answer"[^>]*>([\s\S]*?)<\/details>/)?.[1] ?? ''
    expect(accepted.match(/<div itemprop="text"><p>([^<]+)<\/p><\/div>/)?.[1]).toBe(text)
  }
  const docs = JSON.parse(index) as SearchIndexDocument[]
  const matches = docs.filter((d) => d.id === locale + ':' + pageId || d.route === route)
  expect(matches).toHaveLength(1)
  expect(matches[0]).toMatchObject({ id: locale + ':' + pageId, route, locale, title, excerpt: [question, answer, otherQuestion, otherAnswer].join(' ') })
  for (const surface of [main, index]) {
    expect(surface).not.toContain(confirmed ? pending : '48 W')
    expect(surface).not.toContain(copy[locale === 'en' ? 'zh-CN' : 'en'].question)
    expect(surface).not.toContain('$fact')
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps unconfirmed power out of the FAQ and search, then publishes the same confirmed reference in both languages', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const now = '2026-12-13T10:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(now) })
  const { editor, runtime } = cluster
  const { tenancy, adapters, catalogFacts, orchestration } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.kyb.sandbox).toBe(true)
  const ip = '192.0.2.63'
  const otp = await tenancy.requestLoginOtp({ email: 'faq@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'fixture-faq-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-faq',
    idempotencyKey: 'register-fixture-faq',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const context = () => tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-faq' })
  // Fund only the in-process wallet ledger and use metadata-only sandbox verification.
  await runtime.wallet.topup({ tenantId, amount: fromMajor('50.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'fixture-faq-credit' })
  tenancy.markFirstTopupCompleted(tenantId)
  const review = await tenancy.submitKybCase(context(), {
    registrationCountry: 'MY',
    registrationNumber: 'FIXTURE-FAQ',
    legalName: 'Fixture Lighting',
    legalRepresentative: 'Fixture Owner',
    registeredAddress: 'Fixture Street',
    operatingAddress: 'Fixture Street',
    domainOrCorporateEmailVerified: true,
    beneficialOwners: [{ name: 'Fixture Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/faq/document', retainUntilIso: '2031-12-13T00:00:00Z' }],
    idempotencyKey: 'fixture-faq-verification',
  })
  expect(review.status).toBe('APPROVED')
  const ctx = context()
  expect(ctx.trustLevel).toBe('T1')
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const privacyPageId = randomUUID(),
    termsPageId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: [...locales],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询盘' } } },
    footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Fixture Lighting', 'zh-CN': '示例灯饰' }, social: [], aiNotice: false },
    contact: { email: 'contact@example.test' },
    seo: { titleTemplate: { en: '%s', 'zh-CN': '%s' }, defaultDescription: { en: 'Lighting', 'zh-CN': '灯饰' } },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'HOME', '/', 'Lighting'],
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const) {
    const initialData: PageData = {
      root: { props: { title } },
      content: [{ type: 'RichText', props: { id: 'copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: title }] }] } } }],
    }
    editor.createPage(ctx, { pageId, pageType, route, sourceMode: 'TEMPLATE', locale: 'en', initialData })
  }

  async function rpc(procedure: string, input: unknown, status = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    expect(response.status, procedure).toBe(status)
    const result: unknown = await response.json()
    expect(result).toMatchObject({ ok: status === 200 })
    return result
  }
  const pageId = randomUUID()
  const created = await rpc('editor.createPage', {
    pageId,
    pageType: 'FAQ',
    route: copy.en.route,
    locale: 'en',
    sourceMode: 'TEMPLATE',
    initialData: faq('en'),
  })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  function save(locale: Locale, expectedVersion: number, factId?: string) {
    const pendingData = faq(locale, factId)
    const result = editor.autosaveDraft(ctx, { pageId, locale, expectedVersion, pendingData })
    expect(result).toMatchObject({ saved: true, page: { draftVersion: expectedVersion + 1 } })
    expect(editor.getPage(ctx, pageId).locales[locale]).toStrictEqual(pendingData)
  }
  save('zh-CN', 1)
  const { token } = editor.createPreviewLink(ctx)
  const reader = catalogFacts.readerForTenant(tenantId)
  async function preview(factId?: string) {
    const confirmedFacts = await reader.getMany(factId ? [factId] : [])
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting', confirmedFacts })
    for (const locale of locales)
      inspect(
        files[copy[locale].route.slice(1) + '/index.html']?.content ?? '',
        files['search-index.' + locale + '.json']?.content ?? '',
        locale,
        pageId,
        !!factId,
      )
  }
  async function get(route: string, type: string) {
    const response = await cluster.fetch(new Request('https://' + hostname + route))
    expect(response.status, route).toBe(200)
    expect(response.headers.get('content-type'), route).toContain(type)
    return response.text()
  }
  async function read(confirmed: boolean) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('Local release not found')
    expect(pointer).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
    const snapshots = []
    for (const locale of locales) {
      const index = await get('/search-index.' + locale + '.json', 'application/json')
      const html = await get(copy[locale].route, 'text/html')
      inspect(html, index, locale, pageId, confirmed)
      snapshots.push({ index, html })
    }
    return { pointer, snapshots }
  }
  const publish = (status = 200) => rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' }, status)
  await preview()
  const first = await publish()
  const baseline = await read(false)
  expect(first).toMatchObject({ data: { releaseId: baseline.pointer.releaseId } })

  const actor = { type: 'USER', id: userId } as const
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk', categoryCode: 'lighting', variants: [] })
  const value = { t: 'number', n: 48, unit: 'W' } as const
  const fact = await catalogFacts.createCandidateFact({
    tenantId,
    actor,
    subjectType: 'PRODUCT',
    subjectId: product.id,
    attributeKey: 'wattage',
    value,
    sourceKind: 'MERCHANT_INPUT',
  })
  expect(fact.status).toBe('DRAFT')
  save('en', 2, fact.id)
  save('zh-CN', 3, fact.id)
  const draft = editor.getPage(ctx, pageId)
  expect(await publish(422)).toMatchObject({ error: { code: 'fact_unconfirmed' } })
  expect(await read(false)).toEqual(baseline)

  const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: fact.id, confirmedAtIso: now })
  expect(confirmed).toMatchObject({ id: fact.id, status: 'CONFIRMED', subjectId: product.id, confirmedByUserId: userId, value })
  await preview(fact.id)
  expect(editor.getPage(ctx, pageId)).toStrictEqual(draft)
  expect(await read(false)).toEqual(baseline)
  const second = await publish()
  const updated = await read(true)
  expect(second).toMatchObject({ data: { releaseId: updated.pointer.releaseId } })
  expect(updated.pointer.releaseId).not.toBe(baseline.pointer.releaseId)
  expect(network).not.toHaveBeenCalled()
})
