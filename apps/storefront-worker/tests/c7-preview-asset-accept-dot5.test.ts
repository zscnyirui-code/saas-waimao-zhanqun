// C3-09 / C7-12: a signed preview should load the interactive asset for the version it shows.
// Local renderer and Worker only. Never execute the script or contact an analytics provider.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c9000000-0000-4000-8000-000000000009'
const route = '/fixture-faq'
const previous = { releaseId: 'faq-v1', answer: 'Use the sample form.', analytics: true }
const current = { releaseId: 'faq-v2', answer: 'Use the contact form.', analytics: false }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function localSite() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external fetch in this fixture')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-faq')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()

  async function publish(version: typeof previous) {
    const demo = buildDemoCompileInput()
    const { releaseId, answer } = version
    const analytics = version.analytics ? { ga4MeasurementId: 'G-TEST123456' } : {}
    const item = { question: 'Can I get a sample?', answer: { blocks: [{ type: 'p', children: [{ text: answer }] }] } }
    const en = {
      root: { props: { title: 'Catalogue Questions' } },
      content: [{ type: 'Faq', props: { id: 'faq-item', _v: 1, items: [item] } }],
    }
    const faq = { id: '00000000-0000-4000-8000-00000000fa91', type: 'FAQ' as const, route, document: { schemaVersion: 1, locales: { en } } }
    const artifact = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId,
      releaseId,
      baseUrl,
      trustLevel: 'T1',
      servingState: 'NORMAL',
      site: { settings: { ...demo.site.settings, analytics }, pages: [...demo.site.pages, faq] },
    })
    const path = artifact.hashedInteractiveJsPath
    const script = path && artifact.files[path]?.content
    if (!script) throw new Error('The FAQ fixture must have an interactive script')
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T1', servingState: 'NORMAL', files: artifact.files })
    return { ...version, script }
  }

  async function load(version: Awaited<ReturnType<typeof publish>>, preview = false) {
    const page = new URL(route, baseUrl)
    if (preview) {
      const token = runtime.siteEngine.createSignedPreviewToken({ tenantId, releaseId: version.releaseId, expiresAtMs: Date.now() + 600_000 })
      page.searchParams.set('preview', token)
    }
    const response = await worker.fetch(new Request(page))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    if (preview) {
      expect(response.headers.get('x-robots-tag')).toMatch(/\bnoindex\b/i)
      expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
    }
    const html = await response.text()
    expect(html.includes('https://schema.org/FAQPage')).toBe(true)
    expect(html.includes(version.answer)).toBe(true)
    const other = version.releaseId === current.releaseId ? previous : current
    expect(html.includes(other.answer)).toBe(false)
    expect(html.includes('data-cookie-consent-banner')).toBe(version.analytics)

    // Follow the actual src. Do not invent a version prefix or copy query parameters from the page.
    const src = /<script\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/i.exec(html)?.[1]
    if (!src) throw new Error('Missing FAQ script reference')
    const assetUrl = new URL(src.replaceAll('&amp;', '&'), page)
    expect(assetUrl.origin).toBe(baseUrl)
    const asset = await worker.fetch(new Request(assetUrl))
    const bytes = Buffer.from(await asset.arrayBuffer())
    expect(network.mock.calls.length).toBe(0)
    return { status: asset.status, mime: asset.headers.get('content-type'), matchesRelease: bytes.equals(Buffer.from(version.script)) }
  }
  return { publish, load, pointer: () => runtime.adapters.edgeKv.resolveHost(host) }
}

const javascript = { status: 200, mime: expect.stringMatching(/^(?:application|text)\/javascript\b/i), matchesRelease: true }

it('serves each FAQ and its distinct interactive script while that release is current', async () => {
  const site = localSite()
  const v1 = await site.publish(previous)
  expect(await site.load(v1)).toEqual(javascript)
  const v2 = await site.publish(current)
  expect(v2.script === v1.script).toBe(false)
  expect(await site.load(v2)).toEqual(javascript)
})

it('loads the signed prior FAQ and its own linked script without switching the live release', async () => {
  const site = localSite()
  const v1 = await site.publish(previous)
  const v2 = await site.publish(current)
  const previewAsset = await site.load(v1, true)
  expect(await site.pointer()).toMatchObject({ tenantId, releaseId: v2.releaseId })
  expect(await site.load(v2)).toEqual(javascript)
  expect(previewAsset).toEqual(javascript)
})
