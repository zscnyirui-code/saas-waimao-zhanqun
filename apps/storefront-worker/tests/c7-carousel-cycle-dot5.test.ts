// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-01/02/03/07: offline buyer clicks against the released HTML, CSS and JS.
// Inert synthetic swatches only; this does not measure browser paint or keyboard behavior.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type RenderAssetMeta } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000471'
const releaseId = 'finish-carousel'

function digest(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex')
}

function swatch(id: string, altText: string, color: string) {
  const width = 1200
  const height = 800
  const content = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="100%" height="100%" fill="' + color + '"/></svg>'
  const contentSha256 = digest(content)
  const publicPath = '/assets/swatch.' + contentSha256.slice(0, 16) + '.svg'
  const meta: RenderAssetMeta = { id, altText, contentSha256, width, height, publicPath }
  return { meta, content }
}

// Only the DOM surface used here; the Worker itself is compiled with Node types.
interface BuyerNode {
  querySelectorAll(selector: string): ArrayLike<BuyerNode>
  getAttribute(name: string): string | null
  click(): void
  textContent: string | null
}
interface Page {
  querySelectorAll(selector: string): ArrayLike<BuyerNode>
  createElement(tag: 'style'): BuyerNode
  head: { appendChild(node: BuyerNode): void }
  defaultView: { getComputedStyle(node: BuyerNode): { display: string } }
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): Page } }

function only(parent: Page | BuyerNode, selector: string) {
  const found = parent.querySelectorAll(selector)
  if (found.length !== 1 || !found[0]) throw Error('Expected exactly one ' + selector)
  return found[0]
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('cycles both ways across the hero boundary, with only the active finish displayed and its image matching the label', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Offline carousel test')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { adapters, siteEngine } = runtime
  expect([adapters.profile, adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['local', 'builtin', 'builtin'])
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'lamp-shades')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime })
  const clay = swatch('c7000000-0000-4000-8000-000000000472', 'Clay shade', '#a45740')
  const moss = swatch('c7000000-0000-4000-8000-000000000473', 'Moss shade', '#466347')
  const fog = swatch('c7000000-0000-4000-8000-000000000474', 'Fog shade', '#9daebe')
  const shades = [clay, moss, fog]
  const assets = new Map(shades.map(({ meta }) => [meta.id, meta]))
  const images = Object.fromEntries(shades.map(({ meta, content }) => [meta.publicPath.slice(1), { content, contentType: 'image/svg+xml' }]))
  const media = { kind: 'carousel', images: shades.map(({ meta }) => ({ assetId: meta.id, alt: meta.altText })) }
  const en = {
    root: { props: { title: 'Lamp shades' } },
    content: [{ type: 'Hero', props: { id: 'shade-collection', _v: 1, headline: 'Lamp shades', align: 'start', media } }],
  }
  const demo = buildDemoCompileInput()
  const settings = { ...demo.site.settings, locales: ['en' as const], header: { ...demo.site.settings.header, languageSwitcher: false } }
  const pages = demo.site.pages.map((page) => (page.type === 'HOME' ? { ...page, document: { schemaVersion: 1, locales: { en } } } : page))
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, tenantId, releaseId, baseUrl, assets, site: { settings, pages } })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: demo.trustLevel, files: { ...artifact.files, ...images } })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })

  async function read(path: string, type: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const res = await worker.fetch(new Request(url))
    expect(res.status, path).toBe(200)
    expect(res.headers.get('content-type')?.split(';')[0]).toBe(type)
    return Buffer.from(await res.arrayBuffer())
  }
  const html = (await read('/', 'text/html')).toString('utf8')
  expect(html).toBe(artifact.files['index.html']?.content)
  const page = new DOMParser().parseFromString(html, 'text/html')
  async function asset(path: string | null, file: string | null, ext: string, mime: string) {
    if (!path || !file) throw Error('Missing ' + ext + ' asset')
    expect(path).toBe('/' + file)
    const body = await read(path, mime)
    expect(path).toBe('/assets/site.' + digest(body).slice(0, 12) + '.' + ext)
    const content = body.toString('utf8')
    expect(content).toBe(artifact.files[file]?.content)
    return content
  }
  // Explicitly load only the two compiler-owned, digest-checked assets through the local Worker.
  const style = page.createElement('style')
  style.textContent = await asset(only(page, 'link[rel="stylesheet"]').getAttribute('href'), artifact.hashedCssPath, 'css', 'text/css')
  page.head.appendChild(style)
  const script = await asset(only(page, 'script').getAttribute('src'), artifact.hashedInteractiveJsPath, 'js', 'application/javascript')
  runInNewContext(script, { document: page, window: {}, fetch: network }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })

  const carousel = only(page, 'main [data-carousel]')
  const previous = only(carousel, 'button[aria-label="Previous slide"]')
  const next = only(carousel, 'button[aria-label="Next slide"]')
  async function check(expected: typeof clay) {
    const slides = Array.from(carousel.querySelectorAll('.carousel-slide'))
    expect(slides).toHaveLength(3)
    const active = only(carousel, '.carousel-slide.is-active')
    for (const slide of slides) {
      expect(page.defaultView.getComputedStyle(slide).display).toBe(slide === active ? 'block' : 'none')
    }
    const image = only(active, 'img')
    expect(image.getAttribute('alt')).toBe(expected.meta.altText)
    const path = image.getAttribute('src')
    if (!path) throw Error('Active slide has no image source')
    expect(path).toBe(expected.meta.publicPath)
    const body = await read(path, 'image/svg+xml')
    expect(digest(body)).toBe(expected.meta.contentSha256)
  }
  await check(clay)
  previous.click()
  await check(fog)
  next.click()
  await check(clay)
  next.click()
  await check(moss)
  next.click()
  await check(fog)
  previous.click()
  await check(moss)
  previous.click()
  await check(clay)
  expect(network).not.toHaveBeenCalled()
})
