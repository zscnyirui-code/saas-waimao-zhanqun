// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-01/02/03, D1-12: exercise the released /inquiry script up to review only.
// No submission, response simulation, server receipt, mail or external publication.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

// Minimal offline DOM surface for this Node-only package.
interface Area {
  querySelectorAll(selector: string): ArrayLike<Area>
  getAttribute(name: string): string | null
  readonly textContent: string | null
  readonly hidden: boolean
  readonly checked: boolean
  value: string
  click(): void
  addEventListener(name: string, listener: (event: Event) => void): void
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): Area & { readonly activeElement: Area | null } } }
function only(parent: Area, selector: string) {
  const matches = parent.querySelectorAll(selector)
  const node = matches[0]
  if (matches.length !== 1 || !node) throw Error('Expected one ' + selector + ', got ' + matches.length)
  return node
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps a buyer on invalid fields, then refreshes the review after correcting the requested model and quantity without sending', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw Error('Unexpected network access')
  })
  vi.stubGlobal('fetch', external)
  const now = () => new Date('2026-12-14T05:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const tenantId = 'c7000000-0000-4000-8000-000000000709'
  const releaseId = 'inquiry-review'
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'inquiry-review')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    ...buildDemoCompileInput(),
    tenantId,
    baseUrl,
    releaseId,
    today: now().toISOString().slice(0, 10),
    trustLevel: 'T1',
  })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL' })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function get(path: string, mime: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url, { method: 'GET' }))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  const page = new DOMParser().parseFromString(await get('/inquiry', 'text/html'), 'text/html')
  const src = only(page, 'script[defer][src^="/assets/inquiry-flow."]').getAttribute('src')
  if (!src || !/^\/assets\/inquiry-flow\.[0-9a-f]{12}\.js$/.test(src)) throw Error('No inquiry asset')
  const js = await get(src, 'application/javascript')
  const digest = createHash('sha256').update(js).digest('hex').slice(0, 12)
  expect(src).toBe('/assets/inquiry-flow.' + digest + '.js')
  expect(js).toBe(files[src.slice(1)]?.content)

  const flow = only(page, 'main [data-buyer-inquiry-flow]')
  const submit = vi.fn((event: Event) => event.preventDefault())
  only(flow, 'form').addEventListener('submit', submit)
  runInNewContext(js, { document: page, window: {}, fetch: external }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })
  const edit = only(flow, '[data-step="edit"]')
  const review = only(flow, '[data-step="review"]')
  const sent = only(flow, '[data-step="sent"]')
  const next = only(edit, 'button[type="button"][data-action="to-review"]')
  const back = only(review, 'button[type="button"][data-action="to-edit"]')
  const status = only(flow, '[data-inquiry-status][role="status"]')
  const email = only(edit, 'input[name="email"]')
  const company = only(edit, 'input[name="company"]')
  const message = only(edit, 'textarea[name="message"]')
  const consent = only(edit, 'input[name="consent"][type="checkbox"]')

  function step(expected: 'edit' | 'review') {
    expect([edit.hidden, review.hidden, sent.hidden]).toEqual([expected !== 'edit', expected !== 'review', true])
    expect(only(flow, '[aria-current="step"]').getAttribute('data-step-indicator')).toBe(expected)
    expect(submit).not.toHaveBeenCalled()
    expect(external).not.toHaveBeenCalled()
  }
  function rejected(field: Area) {
    next.click()
    step('edit')
    expect(page.activeElement).toBe(field)
    expect(status.getAttribute('data-state')).toBe('error')
    expect(status.textContent).toBe('Please complete all required fields and accept the consent checkbox.')
  }
  function preview(organization: string, request: string) {
    next.click()
    step('review')
    expect(status.getAttribute('data-state')).toBeNull()
    expect(status.textContent).toBe('')
    expect(page.activeElement).toBe(only(review, 'h2'))
    const fields = ['name', 'email', 'company', 'country', 'message']
    expect(fields.map((name) => only(review, '[data-review-field="' + name + '"]').textContent)).toEqual([
      'Alex Buyer',
      'buyer@example.test',
      organization,
      'Canada',
      request,
    ])
  }

  step('edit')
  const original = 'Please quote 250 units of HX-15.'
  const corrected = 'Please quote 400 units of HX-51.'
  only(edit, 'input[name="name"]').value = '  Alex Buyer  '
  email.value = 'buyer'
  company.value = 'Example Lighting'
  only(edit, 'input[name="country"]').value = 'Canada'
  message.value = original
  expect(consent.checked).toBe(false)
  rejected(email)
  email.value = 'buyer@example.test'
  rejected(consent)
  expect(message.value).toBe(original)
  consent.click()
  expect(consent.checked).toBe(true)
  preview('Example Lighting', original)

  back.click()
  step('edit')
  expect(page.activeElement).toBe(only(edit, 'h1'))
  expect([email.value, company.value, message.value]).toEqual(['buyer@example.test', 'Example Lighting', original])
  message.value = corrected
  company.value = ''
  expect(consent.checked).toBe(true)
  consent.click()
  rejected(consent)
  consent.click()
  preview('—', corrected)
  expect(review.textContent).not.toContain(original)
  expect(review.textContent).not.toContain('Example Lighting')
})
