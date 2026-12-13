// C3-02/04/09, B5-01/03: photo choice is per block and locale, not a global asset replacement.
// Synthetic merchant-upload metadata only. Fetch the actual buyer HTML, not image binaries.
import { randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import type { RenderAssetMeta } from '@platform/renderer'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const hostname = 'lighting-photos.sites.neutral-host.test'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
type Photo = Omit<RenderAssetMeta, 'altText'> & { alt: Record<Locale, string> }
const captions = {
  front: { en: 'Featured model', 'zh-CN': '推荐型号' },
  range: { en: 'Compare the range', 'zh-CN': '系列对比' },
}

function home(): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing standard inquiry form')
  return {
    root: { props: { title: 'Desk lamps' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: 'Desk lamps', media: { kind: 'none' }, align: 'start' } },
      ...(['front', 'range'] as const).map((id) => ({
        type: 'Image',
        props: { id, image: null, aspect: 'auto', caption: captions[id].en, link: { kind: 'inquiry' } },
      })),
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

function checkPage(html: string, locale: Locale, front: Photo, range: Photo) {
  expect(html).toContain('<html lang="' + locale + '"')
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
  const figures = [...main.matchAll(/<figure\b[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/figure>/g)]
  expect(figures.map((m) => m[1])).toEqual(['front', 'range'])
  for (const [slot, expected] of [
    ['front', front],
    ['range', range],
  ] as const) {
    const figure = figures.find((m) => m[1] === slot)?.[2] ?? ''
    expect(figure, slot).toContain('<figcaption>' + captions[slot][locale] + '</figcaption>')
    expect(figure.match(/<img\b/g), slot).toHaveLength(1)
    const image = figure.match(/<a\b[^>]*href="#inquiry"[^>]*>\s*(<img\b[^>]*>)\s*<\/a>/)?.[1] ?? ''
    expect(image, slot).toContain('src="' + expected.publicPath + '"')
    expect(image, slot).toContain('width="' + expected.width + '"')
    expect(image, slot).toContain('height="' + expected.height + '"')
    expect(image, slot).toContain('alt="' + expected.alt[locale] + '"')
  }
  const target = main.match(/<section\b[^>]*id="inquiry"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
  expect(target).toMatch(/<form\b[^>]*action="\/_api\/inquiry"/)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('replaces only the selected mobile photo in each translation and changes buyer pages only on republication', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external fetch in the photo fixture')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T10:00:00.000Z') })
  const { editor, runtime } = cluster
  const { tenancy, adapters, orchestration } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.57'
  const otp = await tenancy.requestLoginOtp({ email: 'photos@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-photo-owner',
    tenantName: 'Lighting Photos',
    tenantSlug: 'lighting-photos',
    idempotencyKey: 'register-photos',
    ip,
  })
  const userId = owner.userId
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'photo-change' })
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
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: { en: 'Inquiry', 'zh-CN': '询盘' } } },
    footer: { columns: [], legal: { privacyPageId, termsPageId }, copyright: { en: 'Lighting Photos', 'zh-CN': '照明图册' }, social: [], aiNotice: false },
    contact: { email: 'photos@example.test' },
    seo: { titleTemplate: { en: '%s', 'zh-CN': '%s' }, defaultDescription: { en: 'Lighting', 'zh-CN': '照明' } },
    analytics: {},
  })
  for (const [pageId, pageType, route, title] of [
    [randomUUID(), 'CONTACT', '/contact', 'Contact'],
    [privacyPageId, 'PRIVACY', '/privacy', 'Privacy'],
    [termsPageId, 'TERMS', '/terms', 'Terms'],
    [randomUUID(), 'NOT_FOUND', '/404', 'Not found'],
  ] as const) {
    editor.createPage(ctx, {
      pageId,
      pageType,
      route,
      sourceMode: 'TEMPLATE',
      locale: 'en',
      initialData: {
        root: { props: { title } },
        content: [{ type: 'RichText', props: { id: 'copy', content: { blocks: [{ type: 'p', children: [{ text: title }] }] }, width: 'normal' } }],
      },
    })
  }
  const shared: Photo = {
    id: randomUUID(),
    publicPath: '/assets/silver-desk.webp',
    width: 1280,
    height: 960,
    contentSha256: 'a'.repeat(64),
    alt: { en: 'Silver desk lamp', 'zh-CN': '银色台灯' },
  }
  const replacement: Photo = {
    id: randomUUID(),
    publicPath: '/assets/brass-desk.webp',
    width: 900,
    height: 1200,
    contentSha256: 'b'.repeat(64),
    alt: { en: 'Brass desk lamp', 'zh-CN': '黄铜台灯' },
  }
  // Only the draft renderer accepts an explicit map. Publishing must recover each asset from the editor RPCs.
  const assets = new Map<string, RenderAssetMeta>()
  for (const { alt, ...meta } of [shared, replacement]) assets.set(meta.id, { ...meta, altText: 'Library default' })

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
  await rpc('editor.createPage', {
    pageId,
    pageType: 'HOME',
    route: '/',
    locale: 'en',
    sourceMode: 'TEMPLATE',
    initialData: home(),
    requiredBlockIds: ['contact'],
  })
  const edit = (command: EditorCommand) => rpc('editor.applyCommand', { pageId, viewportMode: 'MOBILE_SIMPLIFIED', command })
  function select(locale: Locale, blockId: keyof typeof captions, photo: Photo) {
    const { id, alt, ...metadata } = photo
    return edit({
      kind: 'SELECT_ASSET_FOR_SLOT',
      locale,
      blockId,
      propKey: 'image',
      slotKind: 'REAL_PRODUCT_PHOTO',
      asset: { ...metadata, assetId: id, origin: 'MERCHANT_UPLOAD', altText: alt[locale] },
    })
  }
  for (const locale of locales) {
    for (const blockId of ['front', 'range'] as const) {
      await select(locale, blockId, shared)
      if (locale === 'zh-CN') await edit({ kind: 'UPDATE_TEXT_FIELD', locale, blockId, propKey: 'caption', nextValue: captions[blockId][locale] })
    }
  }
  const { token } = editor.createPreviewLink(ctx)
  function preview(english: Photo, chinese: Photo) {
    const { files } = editor.renderPreviewByToken({ token, industry: 'lighting', assets })
    checkPage(files['index.html']?.content ?? '', 'en', english, shared)
    checkPage(files['zh-CN/index.html']?.content ?? '', 'zh-CN', chinese, shared)
  }
  async function buyer(front: Photo) {
    const pointer = await adapters.edgeKv.resolveHost(hostname)
    if (!pointer) throw new Error('No published release')
    expect(pointer).toMatchObject({ hostname, tenantId, releaseId: expect.any(String) })
    const pages = []
    for (const [path, locale] of [
      ['/', 'en'],
      ['/en', 'en'],
      ['/zh-CN', 'zh-CN'],
    ] as const) {
      const response = await cluster.fetch(new Request('https://' + hostname + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      checkPage(html, locale, front, shared)
      pages.push(html)
    }
    return { pointer, pages }
  }
  async function publish(front: Photo) {
    const result = await rpc('site.compileAndPublish', { domainHostname: hostname, industry: 'lighting' })
    const live = await buyer(front)
    expect(result).toMatchObject({ data: { domainHostname: hostname, releaseId: live.pointer.releaseId } })
    return live
  }

  preview(shared, shared)
  const original = await publish(shared)
  await select('en', 'front', replacement)
  preview(replacement, shared)
  expect(await buyer(shared)).toEqual(original)
  await select('zh-CN', 'front', replacement)
  preview(replacement, replacement)
  expect(await buyer(shared)).toEqual(original)
  const updated = await publish(replacement)
  expect(updated.pointer.releaseId).not.toBe(original.pointer.releaseId)
  expect(network).not.toHaveBeenCalled()
})
