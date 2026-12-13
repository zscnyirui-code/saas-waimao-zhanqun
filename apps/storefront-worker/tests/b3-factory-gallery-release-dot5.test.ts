// B3-08, B5-01, C1-01/05, C7-01/02/03. A merchant explicitly rebuilds two
// FactoryGallery blocks from current album membership. No auto-sync or image uploads.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../../../packages/catalog-facts/src/index.ts'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'b3000000-0000-4000-8000-000000000308'
const pageId = 'b3000000-0000-4000-8000-000000000309'
const now = () => new Date('2026-12-13T12:00:00.000Z')
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const groups = ['WORKSHOP', 'TESTING_LAB'] as const
type Group = (typeof groups)[number]
const titles = {
  WORKSHOP: { en: 'Workshop', 'zh-CN': '生产车间' },
  TESTING_LAB: { en: 'Testing laboratory', 'zh-CN': '检测实验室' },
}
const pageTitle = { en: 'Factory gallery', 'zh-CN': '工厂相册' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('moves a workshop photo to the lab in both buyer galleries only after a fresh local release', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external fetch for gallery fixtures')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'gallery-lighting')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const audit = runtime.growthOps.auditLedger
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now })

  function register(digit: string, width: number, en: string, zh: string) {
    const photo = catalogFacts.registerAsset({ tenantId, origin: 'MERCHANT', sha256: digit.repeat(64), width, height: 1200, hasThirdPartyWatermark: false })
    expect(photo).toMatchObject({ origin: 'MERCHANT', publishable: true })
    return { ...photo, text: { en, 'zh-CN': zh }, path: '/assets/' + photo.sha256.slice(0, 16) + '.webp' }
  }
  const assembly = register('a', 1600, 'Assembly line', '装配线')
  const meter = register('b', 1800, 'Light meter', '照度计')
  const packing = register('c', 1700, 'Packing station', '包装工位')
  const chamber = register('d', 1500, 'Temperature chamber', '温度试验箱')
  const photos = [assembly, meter, packing, chamber]
  type Photo = typeof meter
  const assets = new Map<string, RenderAssetMeta>()
  for (const photo of photos) {
    const { id, width, height, sha256, path } = photo
    assets.set(id, { id, width, height, contentSha256: sha256, publicPath: path, altText: 'Unlocalized image' })
  }
  function assign(group: Group, photo: Photo) {
    studio.assignFactoryGalleryAsset({ tenantId, group, assetId: photo.id })
  }
  assign('WORKSHOP', assembly)
  assign('WORKSHOP', meter)
  assign('WORKSHOP', packing)
  assign('TESTING_LAB', chamber)

  function compile(releaseId: string) {
    const albums = studio.getFactoryGalleryByGroup(tenantId)
    function page(locale: Locale) {
      const content = groups.map((group) => {
        const items = albums[group].map((assetId) => {
          const photo = photos.find((p) => p.id === assetId)
          if (!photo) throw new Error('Unknown synthetic gallery asset')
          const alt = photo.text[locale]
          return { image: { assetId, alt }, caption: titles[group][locale] + ': ' + alt }
        })
        return { type: 'FactoryGallery', props: { id: group === 'WORKSHOP' ? 'workshop' : 'lab', _v: 1, title: titles[group][locale], layout: 'grid', items } }
      })
      return { root: { props: { title: pageTitle[locale] } }, content }
    }
    const demo = buildDemoCompileInput()
    const pages = [...demo.site.pages]
    pages.push({ id: pageId, type: 'CUSTOM', route: '/factory', document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } })
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      baseUrl,
      releaseId,
      today: now().toISOString().slice(0, 10),
      assets,
      site: { ...demo.site, pages },
    })
    return { tenantId, releaseId, trustLevel: demo.trustLevel, files }
  }

  async function checkLive(releaseId: string, expected: Record<Group, Photo[]>) {
    expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    const snapshots = []
    for (const locale of locales) {
      const response = await worker.fetch(new Request(baseUrl + (locale === 'en' ? '/factory' : '/zh-CN/factory')))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const html = await response.text()
      expect(html).toContain('<html lang="' + locale + '"')
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? ''
      const sections = [...main.matchAll(/<section\b[^>]*id="(workshop|lab)"[^>]*>([\s\S]*?)<\/section>/g)]
      expect(sections.map((s) => s[1])).toEqual(['workshop', 'lab'])
      for (const [i, group] of groups.entries()) {
        const section = sections[i]?.[2] ?? ''
        const heading = titles[group][locale]
        expect(section).toContain('<h2>' + heading + '</h2>')
        const figures = [...section.matchAll(/<figure>(<img\b[^>]*>)<figcaption>([^<]+)<\/figcaption><\/figure>/g)]
        expect(figures).toHaveLength(expected[group].length)
        for (const [j, photo] of expected[group].entries()) {
          const tag = figures[j]?.[1] ?? ''
          expect(tag).toContain('src="' + photo.path + '"')
          expect(tag).toContain('width="' + photo.width + '"')
          expect(tag).toContain('height="1200"')
          expect(tag).toContain('loading="lazy"')
          expect(tag).toContain('alt="' + photo.text[locale] + '"')
          expect(figures[j]?.[2]).toBe(heading + ': ' + photo.text[locale])
        }
      }
      expect(main.match(/<img\b/g)).toHaveLength(photos.length)
      expect(main.split('src="' + meter.path + '"')).toHaveLength(2)
      snapshots.push(html)
    }
    return snapshots
  }

  const before = { WORKSHOP: [assembly, meter, packing], TESTING_LAB: [chamber] }
  await siteEngine.publishStaticRelease(compile('factory-v1'))
  const live = await checkLive('factory-v1', before)
  assign('TESTING_LAB', meter)
  const next = compile('factory-v2')
  expect(await checkLive('factory-v1', before)).toEqual(live)
  await siteEngine.publishStaticRelease(next)
  await checkLive('factory-v2', { WORKSHOP: [assembly, packing], TESTING_LAB: [chamber, meter] })
  expect(network).not.toHaveBeenCalled()
})
