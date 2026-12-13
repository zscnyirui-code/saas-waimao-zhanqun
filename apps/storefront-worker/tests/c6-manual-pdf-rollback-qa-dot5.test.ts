// B4-06 / C6-08 / C7-02/03: the merchant explicitly selects an attachment by ID for
// each download list and includes its bytes. No automated PDF generation or sync.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../../../packages/catalog-facts/src/index.ts'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c6000000-0000-4000-8000-000000000816'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
const fileIds = { en: 'guide-en', 'zh-CN': 'guide-zh' }
const labels = { en: 'Desk lamp manual', 'zh-CN': '台灯说明书' }
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex').slice(0, 16)

// Minimal one-page manuals, no external PDF dependency. The release adapter takes
// text, so the fixture is ASCII throughout (including the UCS-2 Chinese hex text).
function manual(edition: 'en1' | 'en2' | 'zh') {
  const zh = edition === 'zh'
  const copy = { en1: 'Lamp manual v1: Tap to switch on.', en2: 'Lamp manual v2: Tap to switch on. Hold to dim.', zh: '台灯说明书：轻触开灯。' }[edition]
  const text = zh ? '<' + Buffer.from(copy, 'utf16le').swap16().toString('hex') + '>' : '(' + copy + ')'
  const stream = 'BT /F1 15 Tf 40 150 Td ' + text + ' Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 250] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    zh
      ? '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>'
      : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ]
  if (zh)
    objects.push(
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 7 0 R >>',
      '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 752 /Descent -271 /CapHeight 737 /StemV 58 >>',
    )
  let pdf = '%PDF-1.4\n'
  const xref = ['0000000000 65535 f \n']
  for (const [index, body] of objects.entries()) {
    xref.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n')
    pdf += String(index + 1) + ' 0 obj\n' + body + '\nendobj\n'
  }
  return pdf + 'xref\n0 ' + xref.length + '\n' + xref.join('') + 'trailer\n<< /Size ' + xref.length + ' /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('restores the old English PDF link and bytes without changing the Chinese download or undoing the current catalogue', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected external fetch')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'lamp-manuals')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime })
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
  })
  // Use one studio-owned catalogue service for both product registration and attachment lookup.
  const audit = runtime.growthOps.auditLedger
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit })
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk Touch', categoryCode: 'lighting', variants: [] })
  const readCatalog = () => studio.listEngineeringFiles(tenantId, product.id)
  // PIM stores metadata only. Synthetic file bodies are supplied separately by the merchant.
  const bodies = new Map<string, string>()
  function attach(locale: Locale, content: string) {
    const fileId = fileIds[locale]
    bodies.set(fileId, content)
    studio.attachEngineeringFile(tenantId, product.id, { fileId, kind: 'MANUAL_PDF', fileName: 'manual.pdf', byteSize: Buffer.byteLength(content) })
  }
  async function publish(releaseId: string, specVersion: number) {
    const attachments = readCatalog()
    expect(attachments).toHaveLength(2)
    const downloads: Record<string, { content: string; contentType: string }> = {}
    function page(locale: Locale) {
      const file = attachments.find((f) => f.fileId === fileIds[locale])
      if (!file) throw Error('Missing manual: ' + locale)
      expect(file).toMatchObject({ kind: 'MANUAL_PDF', fileName: 'manual.pdf' })
      const content = bodies.get(file.fileId)
      if (!content) throw Error('Missing fixture bytes')
      expect(Buffer.byteLength(content)).toBe(file.byteSize)
      const path = 'guides/' + file.fileName.replace('.pdf', '.' + digest(content) + '.pdf')
      downloads[path] = { content, contentType: 'application/pdf' }
      const title = labels[locale]
      const item = { title, fileType: 'PDF', link: { kind: 'url', href: baseUrl + '/' + path } }
      return { root: { props: { title } }, content: [{ type: 'DownloadList', props: { id: 'guides', _v: 1, title, items: [item] } }] }
    }
    const demo = buildDemoCompileInput()
    const document = { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } }
    expect(Object.keys(downloads)).toHaveLength(2)
    const list = { id: 'c6000000-0000-4000-8000-000000000817', type: 'DOWNLOADS' as const, route: '/manuals', document }
    const site = { ...demo.site, pages: [...demo.site.pages, list] }
    const compiled = renderer.compileStaticSiteRelease({ ...demo, tenantId, releaseId, baseUrl, trustLevel: 'T1', site })
    const result = await manager.publishWithPrewarmAndAutoRollback({
      tenantId,
      hostname,
      releaseId,
      specVersion,
      trustLevel: 'T1',
      files: { ...compiled.files, ...downloads },
    })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: releaseId, smokeResult: { passed: true } })
  }

  async function check(releaseId: string, expected: Record<Locale, string>) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    expect(
      manager
        .listRetainedReleases(tenantId)
        .filter((r) => r.status === 'LIVE')
        .map((r) => r.releaseId),
    ).toEqual([releaseId])
    const urls = { en: '', 'zh-CN': '' }
    for (const locale of locales) {
      const page = await worker.fetch(new Request(baseUrl + (locale === 'en' ? '/manuals' : '/zh-CN/manuals')))
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('<html lang="' + locale + '"')
      const list = html.match(/<section\b[^>]*id="guides"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? ''
      const links = [...list.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
      expect(links.map((m) => m[2])).toEqual([labels[locale] + ' (PDF)'])
      const url = links[0]?.[1]
      if (!url) throw Error('Missing manual link')
      expect(url).toBe(baseUrl + '/guides/manual.' + digest(expected[locale]) + '.pdf')
      urls[locale] = url
      for (const method of ['HEAD', 'GET']) {
        const response = await worker.fetch(new Request(url, { method }))
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('application/pdf')
        expect(response.headers.get('cache-control')).toContain('immutable')
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (method === 'HEAD') expect(bytes).toHaveLength(0)
        else {
          expect(bytes).toEqual(new TextEncoder().encode(expected[locale]))
          expect(url).toContain('.' + digest(bytes) + '.pdf')
        }
      }
    }
    expect(urls.en).not.toBe(urls['zh-CN'])
    return urls
  }

  const first = { en: manual('en1'), 'zh-CN': manual('zh') }
  const revised = { ...first, en: manual('en2') }
  attach('zh-CN', first['zh-CN'])
  attach('en', first.en)
  await publish('manuals-first', 1)
  const initial = await check('manuals-first', first)
  attach('en', revised.en)
  const latest = readCatalog()
  expect(latest).toEqual(
    expect.arrayContaining(
      locales.map((locale) => ({ kind: 'MANUAL_PDF', fileName: 'manual.pdf', fileId: fileIds[locale], byteSize: Buffer.byteLength(revised[locale]) })),
    ),
  )
  expect(Buffer.byteLength(first.en)).not.toBe(Buffer.byteLength(revised.en))
  await publish('manuals-revised', 2)
  const changed = await check('manuals-revised', revised)
  expect(changed.en).not.toBe(initial.en)
  expect(changed['zh-CN']).toBe(initial['zh-CN'])

  // Restore by ID alone: no new compile, attachment rewrites or manual routing.
  const result = await manager.rollbackToHistoricalRelease({ tenantId, targetReleaseId: 'manuals-first', trustLevel: 'T1' })
  expect(result.activeReleaseId).toBe('manuals-first')
  expect(await check('manuals-first', first)).toEqual(initial)
  expect(readCatalog()).toEqual(latest)
  expect(network).not.toHaveBeenCalled()
})
