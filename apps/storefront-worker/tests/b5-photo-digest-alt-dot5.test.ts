// B5-01/03/09. Explicit handoff: local upload receipt → catalogue → localized Image → buyer HTML.
// The synthetic assets are stored privately; this does not serve PNGs or imply automatic synchronization.
import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../../../packages/catalog-facts/src/index.ts'
import { createTenantStorageAndMediaGateway } from '../../../packages/storage-and-media/src/index.ts'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'b5000000-0000-4000-8000-000000000309'
const pageId = 'b5000000-0000-4000-8000-000000000310'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const width = 480,
  height = 400
const now = () => new Date('2026-12-13T13:00:00.000Z')

// Small valid 8-bit grayscale PNG with one uniform tone, filter 0 and no ancillary chunks.
function sample(tone: number) {
  function u32(n: number) {
    const bytes = Buffer.alloc(4)
    bytes.writeUInt32BE(n)
    return bytes
  }
  function chunk(name: string, data: Buffer) {
    const tagged = Buffer.concat([Buffer.from(name, 'ascii'), data])
    return Buffer.concat([u32(data.length), tagged, u32(crc32(tagged))])
  }
  const header = Buffer.concat([u32(width), u32(height), Buffer.from([8, 0, 0, 0, 0])])
  const rows = Buffer.alloc((width + 1) * height, tone)
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('keeps approved bilingual alt on an identical renamed file but not a different finish, and changes buyer HTML only on republication', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Offline swatch fixture')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine } = runtime
  expect(adapters.profile).toBe('local')
  const audit = runtime.growthOps.auditLedger
  const gateway = createTenantStorageAndMediaGateway({ storage: adapters.storage, audit, now })
  // Register and read through one native catalogue instance; the orchestration facade is not a store handle.
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now })
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'finish-samples')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const contentType = 'image/png'
  async function upload(fileName: string, body: Buffer) {
    const grant = gateway.createPresignedUpload({ tenantId, category: 'assets', fileName, contentType, maxBytes: body.byteLength })
    const receipt = await gateway.executePresignedUpload({ url: grant.url, contentType, body })
    expect(receipt).toMatchObject({
      tenantId,
      objectKey: grant.objectKey,
      contentType,
      sizeBytes: body.byteLength,
      sha256: createHash('sha256').update(body).digest('hex'),
    })
    const download = await gateway.createPresignedDownload({ tenantId, objectKey: receipt.objectKey, actorUserId: 'fixture-owner' })
    const stored = await gateway.verifyAndReadByPresignedDownload(download.url)
    expect(stored.contentType).toBe(contentType)
    expect(Buffer.from(stored.body).equals(body)).toBe(true)
    const photo = catalogFacts.registerAsset({ tenantId, origin: 'MERCHANT', sha256: receipt.sha256, width, height, hasThirdPartyWatermark: false })
    expect(photo).toMatchObject({ tenantId, origin: 'MERCHANT', publishable: true, sha256: receipt.sha256, width, height })
    return { photo, key: receipt.objectKey }
  }
  type Photo = Awaited<ReturnType<typeof upload>>['photo']
  const captions = (photo: Photo) => studio.generateMultilingualAltDrafts({ tenantId, assetId: photo.id, locales, confirmedFacts: [] })
  const approve = (photo: Photo, locale: Locale, text: string) => studio.confirmAssetAltText(tenantId, photo.id, locale, text)
  const src = (photo: Photo) => '/assets/' + photo.sha256 + '.png'
  function compile(releaseId: string, photo: Photo) {
    const copy = captions(photo)
    function page(locale: Locale) {
      const caption = copy[locale]
      if (!caption?.confirmed) throw new Error('Missing approved fixture text: ' + locale)
      const image = { assetId: photo.id, alt: caption.altText }
      const content = [{ type: 'Image', props: { id: 'finish', _v: 1, image, aspect: 'auto' } }]
      return { root: { props: { title: locale === 'en' ? 'Finish sample' : '表面色样' } }, content }
    }
    const demo = buildDemoCompileInput()
    const pages = [...demo.site.pages]
    pages.push({ id: pageId, type: 'CUSTOM', route: '/finish', document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } })
    const asset: RenderAssetMeta = {
      id: photo.id,
      publicPath: src(photo),
      width: photo.width,
      height: photo.height,
      contentSha256: photo.sha256,
      altText: 'Unused library fallback',
    }
    const { files } = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      releaseId,
      baseUrl,
      today: now().toISOString().slice(0, 10),
      assets: new Map([[photo.id, asset]]),
      site: { ...demo.site, pages },
    })
    return { tenantId, releaseId, trustLevel: demo.trustLevel, files }
  }
  async function read(releaseId: string, photo: Photo, expected: Record<Locale, string>) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    const pages = []
    for (const locale of locales) {
      const path = locale === 'en' ? '/finish' : '/zh-CN/finish'
      const res = await worker.fetch(new Request(baseUrl + path))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      const html = await res.text()
      expect(html).toContain('<html lang="' + locale + '"')
      const images = [...html.matchAll(/<figure\b[^>]*\bid="finish"[^>]*>\s*(<img\b[^>]*>)/g)]
      expect(images).toHaveLength(1)
      const tag = images[0]?.[1] ?? ''
      expect(tag).toContain('src="' + src(photo) + '"')
      expect(tag).toContain('alt="' + expected[locale] + '"')
      expect(tag).toContain('width="480"')
      expect(tag).toContain('height="400"')
      expect(html).not.toContain(expected[locale === 'en' ? 'zh-CN' : 'en'])
      pages.push(html)
    }
    return pages
  }

  const silver = sample(192),
    graphite = sample(55)
  const original = await upload('silver.png', silver)
  const first = { en: 'Silver finish', 'zh-CN': '银色表面色样' }
  for (const locale of locales) approve(original.photo, locale, first[locale])
  await siteEngine.publishStaticRelease(compile('finish-v1', original.photo))
  const v1 = await read('finish-v1', original.photo, first)

  const renamed = await upload('finish-card.png', Buffer.from(silver))
  expect(renamed.key).not.toBe(original.key)
  expect(renamed.photo).toStrictEqual(original.photo)
  expect(captions(renamed.photo)).toStrictEqual({ en: { altText: first.en, confirmed: true }, 'zh-CN': { altText: first['zh-CN'], confirmed: true } })
  const amended = { ...first, en: 'Silver finish sample' }
  approve(renamed.photo, 'en', amended.en)
  const v2build = compile('finish-v2', original.photo)
  expect(await read('finish-v1', original.photo, first)).toEqual(v1)
  await siteEngine.publishStaticRelease(v2build)
  const v2 = await read('finish-v2', renamed.photo, amended)

  const replacement = await upload('graphite.png', graphite)
  expect(replacement.photo.id).not.toBe(original.photo.id)
  expect(replacement.photo.sha256).not.toBe(original.photo.sha256)
  expect(gateway.getTenantQuotaSnapshot(tenantId)).toMatchObject({ objectCount: 3, usedBytes: 2 * silver.length + graphite.length })
  const fresh = captions(replacement.photo)
  for (const locale of locales) {
    expect(fresh[locale]?.confirmed).toBe(false)
    expect(fresh[locale]?.altText).not.toBe(amended[locale])
  }
  const final = { en: 'Graphite finish sample', 'zh-CN': '石墨灰表面色样' }
  for (const locale of locales) approve(replacement.photo, locale, final[locale])
  const finalBuild = compile('finish-v3', replacement.photo)
  expect(await read('finish-v2', renamed.photo, amended)).toEqual(v2)
  await siteEngine.publishStaticRelease(finalBuild)
  for (const html of await read('finish-v3', replacement.photo, final)) {
    expect(html).not.toContain(src(original.photo))
    for (const locale of locales) expect(html).not.toContain(amended[locale])
  }
  expect(captions(original.photo)).toStrictEqual({ en: { altText: amended.en, confirmed: true }, 'zh-CN': { altText: amended['zh-CN'], confirmed: true } })
  expect(outbound).not.toHaveBeenCalled()
})
