// C3-10/C5-09/C7-03/C9-01: the only previously advertised guide was the English canonical.
// Let the local publisher collect the editor's own rename rule. No manual redirect map or live crawler.
import { randomUUID } from 'node:crypto'
import { fromMajor } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'guide-market.sites.neutral-host.test'
const origin = 'https://' + hostname
const legacy = '/field-notes'
const moved = '/guides/lighting'
const locales = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof locales)[number]
const titles = { en: 'Lighting guide', 'zh-CN': '工位照明指南', 'zh-TW': '工作燈具選購' }
const bodies = {
  en: 'Measure the distance between the lamp and the workbench.',
  'zh-CN': '测量灯具到工作台的距离。',
  'zh-TW': '請先確認工作燈與作業檯之間的距離。',
}
const paths = { en: moved, 'zh-CN': '/zh-CN' + moved, 'zh-TW': '/zh-TW' + moved }

function guide(locale: Locale): PageData {
  return {
    root: { props: { title: titles[locale] } },
    content: [{ type: 'RichText', props: { id: 'copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: bodies[locale] }] }] } } }],
  }
}

function inspect(html: string, locale: Locale, expanded: boolean) {
  const languages: readonly Locale[] = expanded ? locales : ['en']
  const pathFor = (lang: Locale) => (expanded ? paths[lang] : legacy)
  expect(html).toContain('<html lang="' + locale + '"')
  const body = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  for (const lang of locales) expect(body.includes(bodies[lang]), locale).toBe(lang === locale)

  const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? ''
  const links = head.match(/<link\b[^>]*>/g) ?? []
  const canonical = links.filter((tag) => tag.includes('rel="canonical"')).map((tag) => tag.match(/\shref="([^"]+)"/)?.[1])
  expect(canonical).toEqual([origin + pathFor(locale)])
  const alternates = links
    .filter((tag) => tag.includes('rel="alternate"'))
    .map((tag) => [tag.match(/\shreflang="([^"]+)"/)?.[1], tag.match(/\shref="([^"]+)"/)?.[1]])
  expect(alternates).toHaveLength(languages.length + 1)
  for (const lang of languages) expect(alternates).toContainEqual([lang, origin + pathFor(lang)])
  expect(alternates).toContainEqual(['x-default', origin + pathFor('en')])

  const switcher = html.match(/data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/)?.[1]
  const byLanguage = new Map<Locale, string>()
  if (!expanded) {
    expect(switcher).toBeUndefined()
    return byLanguage
  }
  expect(html).not.toContain(legacy)
  const choices = [...(switcher ?? '').matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)]
  expect(choices).toHaveLength(languages.length)
  for (const lang of languages) {
    const tag = choices.find((choice) => choice[2] === lang.toUpperCase())?.[1]
    const href = tag?.match(/\shref="([^"]+)"/)?.[1]
    if (!href) throw new Error('Missing switch destination: ' + lang)
    expect(href).toBe(pathFor(lang))
    expect(tag?.match(/\saria-current="([^"]+)"/)?.[1]).toBe(lang === locale ? 'page' : undefined)
    byLanguage.set(lang, origin + href)
  }
  return byLanguage
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('redirects the original bookmark and exposes all three guide variants only on explicit republish', async () => {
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
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.kyb.sandbox).toBe(true)
  const ip = '192.0.2.93'
  const otp = await tenancy.requestLoginOtp({ email: 'guides@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'fixture-guides-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'fixture-guides',
    idempotencyKey: 'register-fixture-guides',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const context = () => tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-guides' })
  // Fund only the in-process wallet ledger and use metadata-only sandbox verification.
  await runtime.wallet.topup({ tenantId, amount: fromMajor('50.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'fixture-guides-credit' })
  tenancy.markFirstTopupCompleted(tenantId)
  const review = await tenancy.submitKybCase(context(), {
    registrationCountry: 'MY',
    registrationNumber: 'FIXTURE-GUIDES',
    legalName: 'Fixture Lighting',
    legalRepresentative: 'Fixture Owner',
    registeredAddress: 'Fixture Street',
    operatingAddress: 'Fixture Street',
    domainOrCorporateEmailVerified: true,
    beneficialOwners: [{ name: 'Fixture Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/guides/document', retainUntilIso: '2031-12-13T00:00:00Z' }],
    idempotencyKey: 'fixture-guides-verification',
  })
  expect(review.status).toBe('APPROVED')
  const ctx = context()
  expect(ctx.trustLevel).toBe('T1')
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')

  async function rpc(procedure: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, procedure + ': ' + (response.ok ? 'ok' : JSON.stringify(result))).toBe(200)
    expect(result).toMatchObject({ ok: true })
    return result
  }
  const pointer = () => adapters.edgeKv.resolveHost(hostname)
  async function publish() {
    const receipt = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await pointer()
    if (!live) throw new Error('Missing published pointer')
    expect(live).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    expect(receipt).toMatchObject({ data: { domainHostname: hostname, releaseId: live.releaseId } })
    return live
  }
  async function get(url: string, type = 'text/html') {
    expect(new URL(url).origin).toBe(origin)
    const response = await cluster.fetch(new Request(url))
    expect(response.status, url).toBe(200)
    expect(response.headers.get('content-type')).toContain(type)
    return response.text()
  }
  async function sitemap(expanded: boolean) {
    const xml = await get(origin + '/sitemap.xml', 'application/xml')
    const urls = Array.from(xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g), (match) => match[1] ?? '')
    const guides = urls.filter((url) => url.includes(legacy) || url.includes(moved))
    const expected = expanded ? locales.map((lang) => origin + paths[lang]) : [origin + legacy]
    expect(guides.sort()).toEqual(expected.sort())
    return xml
  }

  const pageId = randomUUID()
  const created = await rpc('editor.createPage', { pageId, pageType: 'CUSTOM', route: legacy, locale: 'en', sourceMode: 'TEMPLATE', initialData: guide('en') })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  const first = await publish()
  const bookmark = origin + legacy
  const original = await get(bookmark)
  inspect(original, 'en', false)
  const firstMap = await sitemap(false)
  expect(editor.getPage(ctx, pageId)).toMatchObject({ pageId, route: legacy, status: 'PUBLISHED' })
  expect(editor.listRedirects(ctx)).toEqual([])

  editor.setPageToDraft(ctx, pageId)
  const renamed = editor.renamePageRoute(ctx, pageId, moved)
  expect(renamed.page).toMatchObject({ pageId, route: moved, status: 'DRAFT' })
  expect(renamed.redirectRule).toMatchObject({ fromRoute: legacy, toRoute: moved, statusCode: 301 })
  expect(editor.listRedirects(ctx)).toEqual([renamed.redirectRule])
  for (const [locale, expectedVersion] of [
    ['zh-CN', 1],
    ['zh-TW', 2],
  ] as const) {
    const saved = editor.autosaveDraft(ctx, { pageId, locale, expectedVersion, pendingData: guide(locale) })
    expect(saved).toMatchObject({ saved: true, page: { pageId, draftVersion: expectedVersion + 1 } })
  }
  expect(editor.getPage(ctx, pageId).locales).toEqual({ en: guide('en'), 'zh-CN': guide('zh-CN'), 'zh-TW': guide('zh-TW') })

  expect(await pointer()).toEqual(first)
  expect(await get(bookmark)).toBe(original)
  expect(await sitemap(false)).toBe(firstMap)
  for (const route of Object.values(paths)) expect((await cluster.fetch(new Request(origin + route))).status, route).toBe(404)

  const second = await publish()
  expect(second.releaseId).not.toBe(first.releaseId)
  expect(editor.getPage(ctx, pageId)).toMatchObject({ pageId, route: moved, status: 'PUBLISHED' })
  const redirect = await cluster.fetch(new Request(bookmark))
  expect(redirect.status).toBe(301)
  const location = redirect.headers.get('location')
  expect(location).toBe(origin + moved)
  if (!location) throw new Error('Missing redirect target')
  const english = await get(location)
  let menu = inspect(english, 'en', true)
  for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
    const url = menu.get(locale)
    if (!url) throw new Error('Missing language link: ' + locale)
    const detail = await get(url)
    menu = inspect(detail, locale, true)
    if (locale === 'en') expect(detail).toBe(english)
  }
  await sitemap(true)
  expect(network).not.toHaveBeenCalled()
})
