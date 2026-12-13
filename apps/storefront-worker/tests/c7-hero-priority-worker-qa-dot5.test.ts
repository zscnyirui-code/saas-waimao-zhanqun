// C7-07/08. Static loading hints + actual first-screen bytes from the local Worker.
// We explicitly package inert, text-based swatches, not a browser, codec or CDN benchmark.
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000708'
const themeIds = ['lighting-studio', 'lighting-architectural', 'lighting-industrial']

function finish(id: string, altText: string, color: string, width: number, height: number) {
  const content =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"><rect width="100%" height="100%" fill="' + color + '"/></svg>'
  const contentSha256 = createHash('sha256').update(content).digest('hex')
  const meta: RenderAssetMeta = { id, width, height, altText, contentSha256, publicPath: '/assets/finish.' + contentSha256.slice(0, 16) + '.svg' }
  return { meta, content }
}

function src(tag: string) {
  const path = /\ssrc="([^"]+)"/.exec(tag)?.[1]
  if (!path) throw new Error('Missing source on ' + tag)
  return path
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('moves the one eager carousel slot with the buyer hero across three lighting themes while serving the audited first-screen script', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Offline buyer fixture')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.profile).toBe('local')
  const hostname = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'pendant-finishes')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const themes = renderer.getThemesForIndustry('lighting')
  const demo = buildDemoCompileInput()
  const finishes = [
    finish('c7000000-0000-4000-8000-000000000711', 'Brass finish', '#b8934f', 1600, 900),
    finish('c7000000-0000-4000-8000-000000000712', 'Slate finish', '#475569', 1440, 810),
    finish('c7000000-0000-4000-8000-000000000713', 'Pearl finish', '#f2efde', 1280, 720),
  ]
  const assets = new Map(finishes.map(({ meta }) => [meta.id, meta]))
  const images = Object.fromEntries(finishes.map(({ meta, content }) => [meta.publicPath.slice(1), { contentType: 'image/svg+xml', content }]))

  async function read(path: string, mime: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')?.split(';')[0]).toBe(mime)
    return Buffer.from(await response.arrayBuffer())
  }

  for (const [offset, themeId] of themeIds.entries()) {
    const theme = themes.find((t) => t.id === themeId)
    if (!theme) throw new Error('Missing built-in theme ' + themeId)
    const order = [...finishes.slice(offset), ...finishes.slice(0, offset)]
    const media = { kind: 'carousel', images: order.map(({ meta }) => ({ assetId: meta.id, alt: meta.altText })) }
    const en = {
      root: { props: { title: 'Pendant light finishes' } },
      content: [{ type: 'Hero', props: { id: 'finish-range', _v: 1, headline: 'Pendant light finishes', align: 'start', media } }],
    }
    const pages = demo.site.pages.map((page) => (page.type === 'HOME' ? { ...page, document: { schemaVersion: 1, locales: { en } } } : page))
    const settings = {
      ...demo.site.settings,
      theme: { id: themeId },
      locales: ['en' as const],
      header: { ...demo.site.settings.header, languageSwitcher: false },
    }
    const releaseId = 'finish-' + themeId
    const artifact = renderer.compileStaticSiteRelease({ ...demo, tenantId, releaseId, baseUrl, theme, site: { pages, settings }, assets })
    const audit = renderer.auditCompiledReleasePerformance(artifact)
    expect(audit).toMatchObject({
      withinBudget: true,
      violations: [],
      thirdPartyScriptCount: 0,
      allImagesHaveDimensions: true,
      allOffscreenImagesLazy: true,
      hasLcpHeroHighPriority: true,
    })
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: demo.trustLevel, files: { ...artifact.files, ...images } })
    expect(await runtime.adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    const html = (await read('/', 'text/html')).toString('utf8')
    expect(html).toBe(artifact.files['index.html']?.content)
    expect(html).toContain('block-hero hero-' + theme.layout.hero + ' ')
    const slides = [...html.matchAll(/<div\b[^>]*\bclass="carousel-slide([^"]*)"[^>]*>\s*(<img\b[^>]*>)/g)]
    expect(slides).toHaveLength(order.length)
    expect(html.match(/<img\b[^>]*\bfetchpriority="high"/g)).toHaveLength(1)
    for (const [index, { meta, content }] of order.entries()) {
      const slide = slides[index]
      const tag = slide?.[2] ?? ''
      expect(slide?.[1]?.split(/\s+/).includes('is-active')).toBe(index === 0)
      expect(tag).toContain('alt="' + meta.altText + '"')
      expect(tag).toContain('width="' + meta.width + '"')
      expect(tag).toContain('height="' + meta.height + '"')
      if (index === 0) {
        expect(tag).toContain('fetchpriority="high"')
        expect(tag).not.toContain('loading="lazy"')
      } else {
        expect(tag).toContain('fetchpriority="low"')
        expect(tag).toContain('loading="lazy"')
      }
      const path = src(tag)
      expect(path).toBe(meta.publicPath)
      const bytes = await read(path, 'image/svg+xml')
      expect(bytes.equals(Buffer.from(content))).toBe(true)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(meta.contentSha256)
    }
    const scripts = html.match(/<script\b[^>]*>/g) ?? []
    expect(scripts).toHaveLength(1)
    const script = src(scripts[0] ?? '')
    expect(script).toBe('/' + artifact.hashedInteractiveJsPath)
    const body = await read(script, 'application/javascript')
    expect(body.byteLength).toBeGreaterThan(0)
    expect(script).toBe('/assets/site.' + createHash('sha256').update(body).digest('hex').slice(0, 12) + '.js')
    const gzipBytes = gzipSync(body).byteLength
    expect(gzipBytes).toBe(audit.compressedScriptBytes)
    expect(gzipBytes).toBeLessThanOrEqual(70 * 1024)
  }
  expect(external).not.toHaveBeenCalled()
})
