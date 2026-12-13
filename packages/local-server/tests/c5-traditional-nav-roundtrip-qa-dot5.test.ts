// C5-01/09: the site's default locale is neither English nor the first item in its language switcher.
// Follow the actual links in compiled HTML. This covers neither browser interaction nor search indexing.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import type { PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'nav-lighting.sites.neutral-host.test'
const locales = ['en', 'zh-CN', 'zh-TW'] as const
type Locale = (typeof locales)[number]
type PageKind = 'home' | 'guide'
const paths = {
  'zh-TW': { home: '/', guide: '/guides/workshop' },
  en: { home: '/en', guide: '/en/guides/workshop' },
  'zh-CN': { home: '/zh-CN', guide: '/zh-CN/guides/workshop' },
}
const labels = { en: 'Workshop guide', 'zh-CN': '车间选灯指南', 'zh-TW': '廠房燈具選購' }
const copy = {
  home: { en: 'Lights for assembly work', 'zh-CN': '装配工位照明产品', 'zh-TW': '組裝區照明型錄' },
  guide: { en: 'Measure the distance from lamp to bench', 'zh-CN': '测量灯具到工作台的距离', 'zh-TW': '請確認工作燈到作業檯的距離' },
}

function page(title: string): PageData {
  return {
    root: { props: { title } },
    content: [{ type: 'Hero', props: { id: 'intro', headline: title, media: { kind: 'none' }, align: 'start' } }],
  }
}

function inspect(html: string, locale: Locale, kind: PageKind) {
  const path = paths[locale][kind]
  expect(html, path).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  for (const lang of locales) {
    expect(main.includes(copy.home[lang]), path).toBe(kind === 'home' && lang === locale)
    expect(main.includes(copy.guide[lang]), path).toBe(kind === 'guide' && lang === locale)
  }
  const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? ''
  const brand = header.match(/<a\b[^>]*class="brand-link"[^>]*>/)?.[0] ?? ''
  const home = brand.match(/\shref="([^"]+)"/)?.[1] ?? ''
  expect(home, path).toBe(paths[locale].home)
  const nav = header.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? ''
  const link = nav.match(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/)
  const guide = link?.[1] ?? ''
  expect([guide, link?.[2]], path).toEqual([paths[locale].guide, labels[locale]])

  const menu = header.match(/data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ''
  const links = [...menu.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)].map(([, attrs, label]) => ({
    label,
    href: attrs?.match(/\shref="([^"]+)"/)?.[1],
    current: attrs?.match(/\saria-current="([^"]+)"/)?.[1],
  }))
  expect(links, path).toHaveLength(locales.length)
  for (const lang of locales) {
    expect(links, path).toContainEqual({
      label: lang.toUpperCase(),
      href: paths[lang][kind],
      current: lang === locale ? 'page' : undefined,
    })
  }
  return { home, guide, switchTo: (lang: Locale) => links.find((l) => l.label === lang.toUpperCase())?.href ?? '' }
}

async function followLinks(read: (path: string) => Promise<string>) {
  const home = await read('/')
  const guide = await read(inspect(home, 'zh-TW', 'home').guide)
  let current = inspect(guide, 'zh-TW', 'guide')
  for (const locale of locales) {
    const detail = await read(current.switchTo(locale))
    current = inspect(detail, locale, 'guide')
    const localHome = await read(current.home)
    const nav = inspect(localHome, locale, 'home')
    expect(await read(nav.guide), locale).toBe(detail)
    if (locale === 'zh-TW') {
      expect(detail).toBe(guide)
      expect(localHome).toBe(home)
    }
  }
  return { home, guide }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the workshop guide and local home connected when visitors switch away from and back to Traditional Chinese', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test uses the in-process cluster only')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:00:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.65'
  const otp = await tenancy.requestLoginOtp({ email: 'nav@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-nav-owner',
    tenantName: 'Nav Lighting',
    tenantSlug: 'nav-lighting',
    idempotencyKey: 'register-nav',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'nav' })
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { userId, tenantId, locale: 'en' })
  orchestration.startOrResumeOnboarding(ctx, 'lighting')
  orchestration.advanceOnboardingStep(ctx, 'SELECT_INDUSTRY')
  const privacyPageId = randomUUID()
  const termsPageId = randomUUID()
  const guideId = randomUUID()
  editor.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'zh-TW',
    locales: [...locales],
    header: {
      logo: null,
      nav: [{ label: labels, link: { kind: 'page', pageId: guideId } }],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询价', 'zh-TW': '詢價' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId, termsPageId },
      copyright: { en: 'Nav Lighting', 'zh-CN': '工位照明', 'zh-TW': '桌燈型錄' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'contact@example.test' },
    seo: { titleTemplate: { en: '%s', 'zh-CN': '%s', 'zh-TW': '%s' }, defaultDescription: copy.home },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'CONTACT', '/contact', '聯絡我們'],
    [privacyPageId, 'PRIVACY', '/privacy', '隱私政策'],
    [termsPageId, 'TERMS', '/terms', '條款'],
    [randomUUID(), 'NOT_FOUND', '/404', '找不到頁面'],
  ] as const) {
    editor.createPage(ctx, { pageId, pageType, route, sourceMode: 'TEMPLATE', locale: 'zh-TW', initialData: page(title) })
  }

  async function rpc(procedure: string, input: unknown) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + procedure, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, procedure + ': ' + (response.ok ? 'success' : JSON.stringify(result))).toBe(200)
    expect(result).toMatchObject({ ok: true })
    return result
  }

  for (const [pageId, pageType, kind, title] of [
    [randomUUID(), 'HOME', 'home', 'Nav Lighting'],
    [guideId, 'CUSTOM', 'guide', 'Nav Lighting | L-680'],
  ] as const) {
    const created = await rpc('editor.createPage', {
      pageId,
      pageType,
      route: paths['zh-TW'][kind],
      sourceMode: 'TEMPLATE',
      locale: 'zh-TW',
      initialData: page(title),
    })
    expect(created).toMatchObject({ data: { pageId, draftVersion: 1 } })
    for (const [locale, draftVersion] of [
      ['zh-TW', 2],
      ['en', 3],
      ['zh-CN', 4],
    ] as const) {
      const command: EditorCommand = { kind: 'UPDATE_TEXT_FIELD', locale, blockId: 'intro', propKey: 'headline', nextValue: copy[kind][locale] }
      const edited = await rpc('editor.applyCommand', { pageId, command })
      expect(edited).toMatchObject({ data: { pageId, draftVersion } })
    }
  }
  const { token } = editor.createPreviewLink(ctx)
  const { files } = editor.renderPreviewByToken({ token, industry: 'lighting' })
  await followLinks(async (path) => {
    const file = path === '/' ? 'index.html' : path.slice(1) + '/index.html'
    const entry = files[file]
    if (!entry) throw new Error('Preview missing ' + file)
    return entry.content
  })

  const published = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
  const pointer = await adapters.edgeKv.resolveHost(hostname)
  expect(pointer).toMatchObject({ tenantId, hostname, releaseId: expect.any(String) })
  expect(published).toMatchObject({ data: { domainHostname: hostname, releaseId: pointer?.releaseId } })
  async function buyer(path: string) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type'), path).toContain('text/html')
    return response.text()
  }
  const result = await followLinks(buyer)
  expect(await buyer('/zh-TW')).toBe(result.home)
  expect(await buyer('/zh-TW/guides/workshop')).toBe(result.guide)
  for (const path of ['/zh-TW/en/guides/workshop', '/zh-TW/zh-CN/guides/workshop']) {
    const response = await cluster.fetch(new Request('https://' + hostname + path))
    expect(response.status, path).toBe(404)
  }
  expect(network).not.toHaveBeenCalled()
})
