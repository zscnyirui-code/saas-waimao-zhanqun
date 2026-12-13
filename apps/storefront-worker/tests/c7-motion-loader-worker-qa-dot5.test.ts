// C7-01/02/08: run the emitted first-screen loader, not a copy of its source.
// A controlled DOM records script insertions; this is not a browser, LCP/CLS or CDN measurement.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { gzipSync } from 'node:zlib'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c7000000-0000-4000-8000-000000000008'

function checkLoader(js: string, motionPath: string, reduce: boolean, hasIdle: boolean) {
  const events = new EventTarget()
  const inserted: { src: string; defer: boolean }[] = []
  const container = { appendChild: (node: { src: string; defer: boolean }) => inserted.push(node) }
  const form = { addEventListener: vi.fn() }
  const document = {
    readyState: 'interactive',
    head: container,
    body: container,
    querySelector: (name: string) =>
      name === 'meta[name="site-motion-layer"]' ? { getAttribute: (key: string) => (key === 'content' ? motionPath : null) } : null,
    querySelectorAll: (name: string) => (name === 'form[data-inquiry-form]' ? [form] : []),
    createElement: (tag: string) => {
      expect(tag).toBe('script')
      return { src: '', defer: false }
    },
  }
  const idle: (() => void)[] = []
  const timers: (() => void)[] = []
  const matchMedia = vi.fn((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' && reduce }))
  const window = {
    addEventListener: events.addEventListener.bind(events),
    matchMedia,
    requestIdleCallback: hasIdle ? (job: () => void) => idle.push(job) : undefined,
    setTimeout: (job: () => void) => timers.push(job),
    fetch: globalThis.fetch,
    document,
  }
  runInNewContext(js, { ...window, window }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })
  expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
  expect(form.addEventListener).toHaveBeenCalledWith('submit', expect.any(Function))
  expect([idle.length, timers.length, inserted.length]).toEqual([0, 0, 0])
  document.readyState = 'complete'
  events.dispatchEvent(new Event('load'))
  expect(inserted).toHaveLength(0)
  expect([idle.length, timers.length]).toEqual(reduce ? [0, 0] : hasIdle ? [1, 0] : [0, 1])
  for (const run of [...idle, ...timers]) run()
  expect(inserted).toEqual(reduce ? [] : [{ src: motionPath, defer: true }])
  expect(form.addEventListener).toHaveBeenCalledTimes(1)
  return inserted[0]?.src
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps inquiries wired, skips motion for reduced motion and defers one same-origin bundle across bilingual republishing', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('No form submission or external requests expected')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'motion-lights')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  const worker = createStorefrontWorker({ runtime })

  async function release(releaseId: string, copyright: { en: string; 'zh-CN': string }) {
    const settings = { ...demo.site.settings, footer: { ...demo.site.settings.footer, copyright } }
    const site = { ...demo.site, settings }
    const artifact = renderer.compileStaticSiteRelease({ ...demo, tenantId, baseUrl, releaseId, site })
    await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: demo.trustLevel, servingState: demo.servingState, files: artifact.files })
    expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })

    async function bundle(path: string, kind: 'site' | 'motion') {
      const url = new URL(path, baseUrl)
      expect(url.origin).toBe(baseUrl)
      const res = await worker.fetch(new Request(url))
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/javascript')
      expect(res.headers.get('cache-control')?.split(/,\s*/)).toEqual(expect.arrayContaining(['public', 'max-age=31536000', 'immutable']))
      const bytes = Buffer.from(await res.arrayBuffer())
      const digest = createHash('sha256').update(bytes).digest('hex')
      expect(path).toBe('/assets/' + kind + '.' + digest.slice(0, 12) + '.js')
      const js = bytes.toString('utf8')
      expect(js.length).toBeGreaterThan(0)
      expect(js).toBe(artifact.files[path.slice(1)]?.content)
      expect(js).not.toMatch(/https?:\/\//i)
      const gzip = gzipSync(bytes).byteLength
      expect(gzip).toBe(kind === 'site' ? artifact.interactiveScriptGzipBytes : artifact.motionScriptGzipBytes)
      expect(gzip).toBeLessThanOrEqual((kind === 'site' ? 70 : 120) * 1024)
      return { js, digest }
    }

    async function page(path: string, locale: keyof typeof copyright) {
      const response = await worker.fetch(new Request(baseUrl + path))
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(response.headers.get('cache-control')).not.toContain('immutable')
      const html = await response.text()
      expect(html).toContain('<html lang="' + locale + '"')
      expect(html).toContain('<p>' + copyright[locale] + '</p>')
      expect(html).toContain('data-motion-preset="fade-up"')
      expect(html.match(/<form\b[^>]*data-inquiry-form="true"[^>]*>/g)).toHaveLength(1)
      const scripts = html.match(/<script\b[^>]*\ssrc=[^>]*>/gi) ?? []
      expect(scripts).toHaveLength(1)
      expect(scripts[0]).toMatch(/\sdefer\b/)
      const src = /\ssrc="([^"]+)"/.exec(scripts[0] ?? '')?.[1]
      const motion = /<meta name="site-motion-layer" content="([^"]+)"/.exec(html)?.[1]
      if (!src || !motion) throw new Error('Missing buyer script or motion reference')
      // No second reference in the HTML (including early script or preload links).
      expect(html.split(motion)).toHaveLength(2)
      const first = await bundle(src, 'site')
      for (const hasIdle of [true, false]) expect(checkLoader(first.js, motion, true, hasIdle)).toBeUndefined()
      const requested = checkLoader(first.js, motion, false, true)
      if (!requested) throw new Error('No deferred motion request')
      expect(checkLoader(first.js, motion, false, false)).toBe(requested)
      const deferred = await bundle(requested, 'motion')
      return { site: first.digest, motion: deferred.digest }
    }

    const digests = await page('/', 'en')
    expect(await page('/zh-CN/contact', 'zh-CN')).toEqual(digests)
    return digests
  }
  const original = await release('motion-first', { en: 'Sample lighting catalogue', 'zh-CN': '样品灯具目录' })
  const revised = await release('motion-second', { en: 'Spring lighting catalogue', 'zh-CN': '春季灯具目录' })
  expect(revised).toEqual(original)
  expect(external).not.toHaveBeenCalled()
})
