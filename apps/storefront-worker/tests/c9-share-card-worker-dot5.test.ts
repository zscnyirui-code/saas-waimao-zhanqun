// C9-01/03, C6-12, C7-02/03. Read only the embedded site URL from ShareBar.
// These are explicit, local SVG fixtures, not auto-generated art or a social preview service.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type RenderAssetMeta,
} from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c9000000-0000-4000-8000-000000001161'
const first = { id: 'c9000000-0000-4000-8000-000000001162', model: 'DL-12', path: '/lights/dl-12' }
const other = { id: 'c9000000-0000-4000-8000-000000001163', model: 'DL-120', path: '/lights/dl-120' }
const hash = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex')

function card(id: string, label: string, color: string) {
  const content =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="100%" height="100%" fill="' +
    color +
    '"/><text x="40" y="80">' +
    label +
    '</text></svg>'
  const contentSha256 = hash(content)
  const meta: RenderAssetMeta = {
    id,
    width: 1200,
    height: 630,
    contentSha256,
    publicPath: '/assets/card.' + contentSha256.slice(0, 16) + '.svg',
    altText: 'Library: ' + label,
  }
  return { content, meta, ref: { assetId: id, alt: label } }
}
type Card = ReturnType<typeof card>
const brand = card('c9000000-0000-4000-8000-000000001164', 'Lighting catalogue', '#eeeeee')
const copper = card('c9000000-0000-4000-8000-000000001165', 'DL-12 copper trim', '#ce9357')
const white = card('c9000000-0000-4000-8000-000000001166', 'DL-12 white trim', '#ffffff')

function page(item: typeof first, override?: Card): CompileInput['site']['pages'][number] {
  const props = { title: item.model, description: 'Fixture selection: ' + item.model, ...(override ? { ogImage: override.ref } : {}) }
  const content = [
    { type: 'Hero', props: { id: 'light', _v: 1, headline: item.model, align: 'start', media: { kind: 'none' } } },
    { type: 'ShareBar', props: { id: 'recommend', _v: 1, label: 'Share this model', networks: ['email'] } },
  ]
  return { id: item.id, type: 'CUSTOM', route: item.path, document: { schemaVersion: 1, locales: { en: { root: { props }, content } } } }
}

function single(html: string, pattern: RegExp) {
  const values = Array.from(html.matchAll(pattern), (match) => match[1])
  expect(values, pattern.source).toHaveLength(1)
  if (!values[0]) throw Error('Missing value: ' + pattern.source)
  return values[0]
}

function siteLink(html: string) {
  const href = single(html, /<a\b[^>]*\bclass="share-link share-email"[^>]*\bhref="([^"]+)"/g)
  const link = new URL(href)
  expect(link.protocol).toBe('mailto:')
  const target = link.searchParams.get('body')
  if (!target) throw Error('No site address in the share control')
  return target
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('reads the current DL-12 card from its original link only after publication, while DL-120 keeps the default card', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Offline fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl, adapters.mail.sandbox]).toEqual(['builtin', 'builtin', true])
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'lighting-cards')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  function input(releaseId: string, images: Card[], override?: Card): CompileInput {
    const settings = { ...demo.site.settings, seo: { ...demo.site.settings.seo, ogImage: brand.ref } }
    const site = { settings, pages: [...demo.site.pages, page(first, override), page(other)] }
    return { ...demo, tenantId, baseUrl, releaseId, trustLevel: 'T1', site, assets: new Map(images.map((c) => [c.meta.id, c.meta])) }
  }
  async function publish(plan: CompileInput, artifact: CompiledReleaseArtifact, images: Card[]) {
    const files = { ...artifact.files }
    for (const image of images) {
      const key = image.meta.publicPath.slice(1)
      expect(files[key]).toBeUndefined()
      files[key] = { content: image.content, contentType: 'image/svg+xml' }
    }
    await siteEngine.publishStaticRelease({ tenantId, releaseId: plan.releaseId, trustLevel: plan.trustLevel, files })
  }
  async function get(href: string, mime: string) {
    const url = new URL(href, baseUrl)
    if (url.origin !== baseUrl) throw Error('Only the local storefront can be read')
    const response = await worker.fetch(new Request(url))
    expect(response.status, url.pathname).toBe(200)
    expect(response.headers.get('content-type')?.split(';')[0]).toBe(mime)
    return Buffer.from(await response.arrayBuffer())
  }
  async function inspect(target: string, item: typeof first, expected: Card) {
    expect(target).toBe(baseUrl + item.path)
    const html = (await get(target, 'text/html')).toString('utf8')
    expect(siteLink(html)).toBe(target)
    expect(single(html, /<link rel="canonical" href="([^"]+)"/g)).toBe(target)
    expect(single(html, /<meta property="og:url" content="([^"]+)"/g)).toBe(target)
    expect(single(html, /<h1>([^<]+)<\/h1>/g)).toBe(item.model)
    expect(single(html, /<meta property="og:description" content="([^"]+)"/g)).toBe('Fixture selection: ' + item.model)
    expect(single(html, /<meta property="og:image:alt" content="([^"]+)"/g)).toBe(expected.ref.alt)
    const image = single(html, /<meta property="og:image" content="([^"]+)"/g)
    expect(image).toBe(baseUrl + expected.meta.publicPath)
    const bytes = await get(image, 'image/svg+xml')
    expect(hash(bytes)).toBe(expected.meta.contentSha256)
    expect(bytes.equals(Buffer.from(expected.content))).toBe(true)
    return html
  }

  let active = input('catalogue', [brand])
  let artifact = renderer.compileStaticSiteRelease(active)
  await publish(active, artifact, [brand])
  const savedA = siteLink((await get(first.path, 'text/html')).toString('utf8'))
  const savedB = siteLink((await get(other.path, 'text/html')).toString('utf8'))
  async function pair(releaseId: string, expected: Card) {
    expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    return { a: await inspect(savedA, first, expected), b: await inspect(savedB, other, brand) }
  }
  let previous = await pair(active.releaseId, brand)
  let current = brand
  for (const nextCard of [copper, white]) {
    const images = [brand, nextCard]
    const next = input(nextCard === copper ? 'copper-trim' : 'white-trim', images, nextCard)
    const delta = compileIncrementalSiteRelease(artifact, active, next, renderer.fullBlockRegistry)
    expect(delta.mode).toBe('INCREMENTAL')
    expect(delta.recompiledPageIds).toEqual([first.id])
    expect(delta.reusedPageIds).toContain(other.id)
    expect(delta.artifact).toEqual(renderer.compileStaticSiteRelease(next))
    expect(await pair(active.releaseId, current)).toEqual(previous)
    await publish(next, delta.artifact, images)
    const published = await pair(next.releaseId, nextCard)
    expect(published.a).not.toContain(current.meta.publicPath)
    expect(published.b).toBe(previous.b)
    previous = published
    current = nextCard
    active = next
    artifact = delta.artifact
  }
  expect(network).not.toHaveBeenCalled()
})
