// C9-01/03, C5-09: remove only the Simplified Chinese page override, not the translation itself.
// Inspect draft and buyer HTML locally. This is not a social crawler, image generator or indexing test.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'share-copy.sites.neutral-host.test'
const route = '/lighting-guide'
const locales = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof locales)[number]
const titles = { en: 'Workshop guide', 'zh-CN': '车间选灯指南', 'zh-TW': '廠房燈具選購' }
const bodies = { en: 'Check the height of the bench.', 'zh-CN': '先测量工作台高度。', 'zh-TW': '請先確認作業檯高度。' }
const fullTitles = { en: 'Workshop guide | Desk Lighting', 'zh-CN': '工位照明 · 车间选灯指南', 'zh-TW': '廠房燈具選購｜桌燈型錄' }
const defaults = { en: 'Catalogue of workshop lights.', 'zh-CN': '车间照明产品目录。', 'zh-TW': '工作燈具型錄與選購資訊。' }
const enOverride = 'How to choose a lamp for a workbench.'
const cnOverride = '车间工作台灯具选型建议。'

function page(title: string, text: string, description?: string): PageData {
  return {
    root: { props: description === undefined ? { title } : { title, description } },
    content: [{ type: 'RichText', props: { id: 'copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}

function pathFor(locale: Locale) {
  return locale === 'en' ? route : '/' + locale + route
}

function checkPage(html: string, locale: Locale, cnDescription: string, origin: string) {
  const description = locale === 'en' ? enOverride : locale === 'zh-CN' ? cnDescription : defaults['zh-TW']
  const expectedUrl = origin + pathFor(locale)
  const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? ''
  const meta = head.match(/<meta\b[^>]*>/g) ?? []
  const links = head.match(/<link\b[^>]*>/g) ?? []
  const canonical = links.filter((tag) => tag.includes('rel="canonical"')).map((tag) => tag.match(/\shref="([^"]*)"/)?.[1])
  expect(canonical, locale).toEqual([expectedUrl])
  expect(
    [...head.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]),
    locale,
  ).toEqual([fullTitles[locale]])
  for (const [attribute, expected] of [
    ['name="description"', description],
    ['property="og:title"', fullTitles[locale]],
    ['property="og:description"', description],
    ['property="og:url"', expectedUrl],
    ['property="og:locale"', locale],
  ] as const) {
    const values = meta.filter((tag) => tag.includes(attribute)).map((tag) => tag.match(/\scontent="([^"]*)"/)?.[1])
    expect(values, locale + ' ' + attribute).toEqual([expected])
  }
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  for (const lang of locales) expect(main.includes(bodies[lang]), locale).toBe(lang === locale)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('removes one page-specific summary in preview, then publishes the local fallback without changing its siblings', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests in the sharing metadata fixture')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T07:40:00Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.49'
  const otp = await tenancy.requestLoginOtp({ email: 'guide@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-guide-owner',
    tenantName: 'Desk Lighting',
    tenantSlug: 'desk-lighting',
    idempotencyKey: 'register-desk-lighting',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'share-copy' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: [...locales],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询价', 'zh-TW': '詢價' } } },
    footer: {
      columns: [],
      legal: { privacyPageId, termsPageId },
      copyright: { en: 'Desk Lighting', 'zh-CN': '工位照明', 'zh-TW': '桌燈型錄' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'guide@example.test' },
    seo: { titleTemplate: { en: '%s | Desk Lighting', 'zh-CN': '工位照明 · %s', 'zh-TW': '%s｜桌燈型錄' }, defaultDescription: defaults },
    analytics: {},
  })
  for (const [pageId, pageType, path, title] of [
    [randomUUID(), 'HOME', '/', 'Desk Lighting'],
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const)
    editor.createPage(ctx, { pageId, pageType, route: path, sourceMode: 'TEMPLATE', locale: 'en', initialData: page(title, title) })

  async function rpc(procedure: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, procedure).toBe(200)
    expect(result, procedure).toMatchObject({ ok: true })
    return result
  }
  const pageId = randomUUID()
  const created = await rpc('editor.createPage', {
    pageId,
    pageType: 'CUSTOM',
    route,
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: page(titles.en, bodies.en, enOverride),
  })
  expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
  function save(locale: Locale, expectedVersion: number, description?: string) {
    const pendingData = page(titles[locale], bodies[locale], description)
    const saved = editor.autosaveDraft(ctx, { pageId, locale, expectedVersion, pendingData })
    expect(saved).toMatchObject({ saved: true, page: { draftVersion: expectedVersion + 1 } })
    expect(editor.getPage(ctx, pageId).locales[locale]).toEqual(pendingData)
  }
  save('zh-CN', 1, cnOverride)
  save('zh-TW', 2)
  const { token } = editor.createPreviewLink(ctx)
  function preview(cnDescription: string) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
    for (const locale of locales) {
      const file = pathFor(locale).slice(1) + '/index.html'
      checkPage(files[file]?.content ?? '', locale, cnDescription, 'https://preview-' + tenantId.slice(0, 8) + '.platform.example')
    }
  }
  const liveOrigin = 'https://' + hostname
  async function readLive(cnDescription: string) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('Missing local release pointer')
    expect(pointer).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
    const pages = new Map<Locale, string>()
    for (const locale of locales) {
      const response = await cluster.fetch(new Request(liveOrigin + pathFor(locale)))
      expect(response.status, locale).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      checkPage(html, locale, cnDescription, liveOrigin)
      pages.set(locale, html)
    }
    return { pointer, pages }
  }
  async function publish(cnDescription: string) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await readLive(cnDescription)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.pointer.releaseId } })
    return live
  }

  preview(cnOverride)
  const initial = await publish(cnOverride)
  // The per-page field is omitted, not saved as an empty description or copied from global settings.
  save('zh-CN', 3)
  preview(defaults['zh-CN'])
  expect(await readLive(cnOverride)).toEqual(initial)
  const updated = await publish(defaults['zh-CN'])
  expect(updated.pointer.releaseId).not.toBe(initial.pointer.releaseId)
  for (const locale of ['en', 'zh-TW'] as const) expect(updated.pages.get(locale)).toBe(initial.pages.get(locale))
  expect(updated.pages.get('zh-CN')).not.toContain(cnOverride)
  expect(network).not.toHaveBeenCalled()
})
