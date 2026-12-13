// C7-02/C1-04: use the URLs delivered to a buyer, not the compiler's asset manifest.
// A new Worker request verifies origin headers, not a browser or CDN cache hit.
import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000002'

function cachePolicy(response: Response) {
  const directives = (response.headers.get('cache-control') ?? '').toLowerCase().split(/,\s*/)
  const age = directives.find((item) => /^max-age=\d+$/.test(item))
  if (!age) throw new Error('Missing explicit cache lifetime')
  return { seconds: Number(age.slice('max-age='.length)), immutable: directives.includes('immutable') }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('rotates the published stylesheet but reuses unchanged script bytes across two themes and a return to the first', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('External fetch is not part of this fixture')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'catalogue-assets')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  const worker = createStorefrontWorker({ runtime })
  const themes = renderer.getThemesForIndustry('lighting')
  const a = themes.find((theme) => theme.id === 'lighting-studio')
  const b = themes.find((theme) => theme.id === 'lighting-architectural')
  if (!a || !b) throw new Error('Both built-in lighting themes are required')
  expect(a.tokens.color.primary).not.toBe(b.tokens.color.primary)

  async function page(path: string, layout: string) {
    const response = await worker.fetch(new Request(baseUrl + path))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const policy = cachePolicy(response)
    expect(policy.immutable).toBe(false)
    expect(policy.seconds).toBeLessThan(3600)
    const html = await response.text()
    expect(html.match(/<header\b[^>]*>/i)?.[0]).toContain('data-layout="' + layout + '"')
    const styles = (html.match(/<link\b[^>]*>/gi) ?? []).filter((tag) => /\srel=["']stylesheet["']/i.test(tag))
    const scripts = (html.match(/<script\b[^>]*>/gi) ?? []).filter((tag) => /\ssrc=/i.test(tag))
    expect(styles).toHaveLength(1)
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toMatch(/\sdefer\b/i)
    const css = /\shref=["']([^"']+)["']/i.exec(styles[0] ?? '')?.[1]
    const js = /\ssrc=["']([^"']+)["']/i.exec(scripts[0] ?? '')?.[1]
    if (!css || !js) throw new Error('Missing published asset URL')
    return { css: new URL(css, baseUrl + path).href, js: new URL(js, baseUrl + path).href }
  }

  async function asset(url: string, extension: 'css' | 'js') {
    expect(new URL(url).origin).toBe(baseUrl)
    const get = await worker.fetch(new Request(url))
    expect(get.status, url).toBe(200)
    expect(get.headers.get('content-type')).toContain(extension === 'css' ? 'text/css' : 'application/javascript')
    const bytes = new Uint8Array(await get.arrayBuffer())
    expect(bytes.length).toBeGreaterThan(0)
    const digest = createHash('sha256').update(bytes).digest('hex')
    expect(url).toBe(baseUrl + '/assets/site.' + digest.slice(0, 12) + '.' + extension)
    const policy = cachePolicy(get)
    expect(policy.immutable).toBe(true)
    expect(policy.seconds).toBeGreaterThanOrEqual(31536000)
    const head = await worker.fetch(new Request(url, { method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe(get.headers.get('content-type'))
    expect(head.headers.get('cache-control')).toBe(get.headers.get('cache-control'))
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    return { digest, text: new TextDecoder().decode(bytes) }
  }

  async function release(theme: typeof demo.theme, releaseId: string) {
    const settings = { ...demo.site.settings, theme: { id: theme.id } }
    const site = { ...demo.site, settings }
    const { files } = renderer.compileStaticSiteRelease({ ...demo, tenantId, baseUrl, releaseId, theme, site })
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: demo.trustLevel, servingState: demo.servingState, files })
    expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    const urls = await page('/', theme.layout.header)
    expect(await page('/zh-CN/contact', theme.layout.header)).toEqual(urls)
    const css = await asset(urls.css, 'css')
    expect(css.text).toContain('--color-primary: ' + theme.tokens.color.primary + ';')
    const js = await asset(urls.js, 'js')
    return { urls, cssDigest: css.digest, jsDigest: js.digest }
  }

  const first = await release(a, 'studio-one')
  const second = await release(b, 'architectural-two')
  expect(second.urls.css).not.toBe(first.urls.css)
  expect(second.cssDigest).not.toBe(first.cssDigest)
  expect(second.urls.js).toBe(first.urls.js)
  expect(second.jsDigest).toBe(first.jsDigest)
  expect(await release(a, 'studio-three')).toEqual(first)
  expect(external).not.toHaveBeenCalled()
})
