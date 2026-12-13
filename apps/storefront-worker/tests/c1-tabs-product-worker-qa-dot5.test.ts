// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C1-04/05, C7-01/03: real published markup and first-screen JS, offline DOM.
// The fixture has no merchant scripts, external resources or form submissions.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'c1000000-0000-4000-8000-000000000901'
const path = '/lamps/shelf-light'
const original = [
  { label: 'Mounting', text: 'Attach the shelf bracket.' },
  { label: 'Finishes', text: 'Available in sand and mist.' },
  { label: 'Packing', text: 'The carton contains the light and the bracket.' },
]
const revised = [
  { label: 'Packing', text: 'The carton now includes a cable guide.' },
  { label: 'Mounting', text: 'Fit the clip before seating the lamp.' },
  { label: 'Finishes', text: 'Choose graphite or mist.' },
]
const spaces = [
  { label: 'Reading corner', text: 'Open shelves' },
  { label: 'Work area', text: 'Workbench lighting' },
]
type Info = typeof original

function product(info: Info) {
  const items = info.map(({ label, text }) => ({ label, content: { blocks: [{ type: 'p', children: [{ text }] }] } }))
  const tabs = spaces.map(({ label, text }) => ({ label, heading: text, bullets: [] }))
  const en = {
    root: { props: { title: 'Shelf light' } },
    content: [
      { type: 'Tabs', props: { id: 'product-info', _v: 1, title: 'Product information', items } },
      { type: 'Showcase', props: { id: 'use-cases', _v: 1, _variant: 'tabs', title: 'Applications', tabs, logos: [], awards: [] } },
    ],
  }
  return { id: 'c1000000-0000-4000-8000-000000000902', route: path, type: 'CUSTOM' as const, document: { schemaVersion: 1, locales: { en } } }
}

// The worker package uses Node fetch types. Keep this small DOM view module-local.
interface TabNode {
  querySelectorAll(selector: string): ArrayLike<TabNode>
  getAttribute(name: string): string | null
  textContent: string | null
  readonly classList: { contains(name: string): boolean }
  readonly id: string
  readonly hidden: boolean
  click(): void
}
interface ParsedBuyerPage {
  getElementById(id: string): TabNode | null
  querySelectorAll(selector: string): ArrayLike<TabNode>
  documentElement: { lang: string }
  body: { textContent: string }
}
declare const DOMParser: { new (): { parseFromString(html: string, mime: 'text/html'): ParsedBuyerPage } }

function group(doc: ParsedBuyerPage, groupId: string, expected: Info) {
  const area = doc.getElementById(groupId)
  if (!area) throw Error('Missing published group ' + groupId)
  const buttons = Array.from(area.querySelectorAll('[role="tablist"] button[role="tab"]'))
  const panels = Array.from(area.querySelectorAll('[role="tabpanel"]'))
  expect(buttons.map((b) => b.textContent)).toEqual(expected.map((entry) => entry.label))
  expect(panels).toHaveLength(buttons.length)
  function check(selected: string) {
    const active = buttons.filter((b) => b.getAttribute('aria-selected') === 'true')
    expect(active.map((b) => b.textContent)).toEqual([selected])
    expect(panels.filter((p) => !p.hidden)).toHaveLength(1)
    for (const [i, b] of buttons.entries()) {
      const panel = doc.getElementById(b.getAttribute('aria-controls') ?? '')
      if (!panel) throw Error('Tab without panel')
      expect(panels.includes(panel)).toBe(true)
      expect(b.id).not.toBe('')
      expect(panel.getAttribute('aria-labelledby')).toBe(b.id)
      expect(panel.textContent).toBe(expected[i]?.text)
      const current = b.textContent === selected
      expect(b.getAttribute('aria-selected')).toBe(String(current))
      expect(b.classList.contains('is-active')).toBe(current)
      expect(panel.hidden).toBe(!current)
    }
  }
  function choose(label: string) {
    const button = buttons.find((b) => b.textContent === label)
    if (!button) throw Error('Missing buyer tab: ' + label)
    button.click()
  }
  return { check, choose }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps product details and applications independent when a merchant republishes reordered tabs', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw Error('No external requests')
  })
  vi.stubGlobal('fetch', external)
  const runtime = createPlatformBackendRuntime()
  const { siteEngine, adapters } = runtime
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'app-tabs')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const worker = createStorefrontWorker({ runtime })
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  const { trustLevel, servingState } = demo
  function compile(releaseId: string, info: Info) {
    const site = { ...demo.site, pages: [...demo.site.pages, product(info)] }
    const artifact = renderer.compileStaticSiteRelease({ ...demo, tenantId, releaseId, baseUrl, site })
    return { releaseId, artifact }
  }
  async function publish(version: ReturnType<typeof compile>) {
    await siteEngine.publishStaticRelease({ tenantId, releaseId: version.releaseId, trustLevel, servingState, files: version.artifact.files })
  }
  async function read(url: string, mime: string) {
    const target = new URL(url, baseUrl)
    expect(target.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(target.href))
    expect(response.status, url).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  async function open(artifact: CompiledReleaseArtifact) {
    const html = await read(path, 'text/html')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.documentElement.lang).toBe('en')
    expect(doc.querySelectorAll('[role="tablist"]')).toHaveLength(2)
    const scripts = Array.from(doc.querySelectorAll('script'))
    expect(scripts).toHaveLength(1)
    const src = scripts[0]?.getAttribute('src')
    if (!src || !artifact.hashedInteractiveJsPath) throw Error('Missing local site script')
    expect(src).toBe('/' + artifact.hashedInteractiveJsPath)
    const script = await read(src, 'application/javascript')
    // Only execute the renderer-owned asset matched against this release, never HTML.
    expect(script).toBe(artifact.files[artifact.hashedInteractiveJsPath]?.content)
    expect(src).toBe('/assets/site.' + createHash('sha256').update(script).digest('hex').slice(0, 12) + '.js')
    runInNewContext(script, { document: doc, window: {}, fetch: external }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })
    return { doc, html }
  }
  async function exercise(version: ReturnType<typeof compile>, info: Info, old: Info, firstLabel: string) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId: version.releaseId })
    const { doc, html } = await open(version.artifact)
    const details = group(doc, 'product-info', info)
    const uses = group(doc, 'use-cases', spaces)
    for (const entry of old) expect(doc.body.textContent).not.toContain(entry.text)
    function verify(productLabel: string, application: string) {
      details.check(productLabel)
      uses.check(application)
    }
    verify(firstLabel, 'Reading corner')
    details.choose('Finishes')
    verify('Finishes', 'Reading corner')
    uses.choose('Work area')
    verify('Finishes', 'Work area')
    details.choose('Packing')
    verify('Packing', 'Work area')
    uses.choose('Reading corner')
    verify('Packing', 'Reading corner')
    details.choose('Mounting')
    verify('Mounting', 'Reading corner')
    return html
  }
  const before = compile('tabs-1', original)
  await publish(before)
  const baseline = await exercise(before, original, revised, 'Mounting')
  const after = compile('tabs-2', revised)
  expect(await exercise(before, original, revised, 'Mounting')).toBe(baseline)
  await publish(after)
  expect(await exercise(after, revised, original, 'Packing')).not.toBe(baseline)
  expect(external).not.toHaveBeenCalled()
})
