// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-01/03/10, C1-03. B06 client-side filters on one local static release.
// Merchant-authored links and form headings, not automatic PIM publication or prefill.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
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
  dispatchEvent(event: Event): boolean
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): Area } }
function only(parent: Area, selector: string) {
  const matches = parent.querySelectorAll(selector)
  const node = matches[0]
  if (matches.length !== 1 || !node) throw Error('Expected one ' + selector + ', got ' + matches.length)
  return node
}

const lamps = [
  { sku: 'HB-12', watts: 12, shape: 'Linear', mark: 'CE' },
  { sku: 'HB-120', watts: 120, shape: 'Linear', mark: 'IECEx' },
  { sku: 'HB-48', watts: 48, shape: 'Round', mark: 'CE' },
  { sku: 'WK-72', watts: 72, shape: 'Linear', mark: 'CE' },
]

function detail(sku: string, route: string, factId: string, index: number): CompileInput['site']['pages'][number] {
  const title = 'Ask about ' + sku
  const primaryAction = { label: title, link: { kind: 'inquiry' } }
  const source = { kind: 'rows', rows: [{ label: 'Rated power', value: { $fact: factId } }] }
  const content = [
    { type: 'Hero', props: { id: 'lamp', _v: 1, headline: sku, media: { kind: 'none' }, align: 'start', primaryAction } },
    { type: 'SpecTable', props: { id: 'spec', _v: 1, striped: false, source } },
    {
      type: 'InquiryForm',
      props: { id: 'ask', _v: 1, title, extraFields: [], submitLabel: 'Send inquiry', successMessage: 'Thank you.', consentText: 'I agree to be contacted.' },
    },
  ]
  const en = { root: { props: { title: sku } }, content }
  return { id: 'c7000000-0000-4000-8000-00000000056' + index, route, type: 'CUSTOM', document: { schemaVersion: 1, locales: { en } } }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('intersects the buyer keyword, category and certification, recovers from zero matches and follows the right power and inquiry anchor', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-14T04:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, catalogFacts, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.76'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@catalog-lights.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'catalog-owner',
    tenantName: 'Catalog Lights',
    tenantSlug: 'catalog-lights',
    idempotencyKey: 'register-catalog-lights',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const products = []
  const pages = []
  const factIds = []
  for (const [index, { sku, watts, shape, mark }] of lamps.entries()) {
    const { id } = catalogFacts.upsertProduct({ tenantId, modelCode: sku, categoryCode: 'lighting', variants: [] })
    const value = { t: 'number', n: watts, unit: 'W' } as const
    const candidate = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: id,
      attributeKey: 'wattage',
      sourceKind: 'MERCHANT_INPUT',
      value,
    })
    const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: candidate.id, confirmedAtIso: now().toISOString() })
    expect(confirmed).toMatchObject({ subjectId: id, value, status: 'CONFIRMED' })
    factIds.push(confirmed.id)
    const detailHref = '/products/' + sku.toLowerCase()
    pages.push(detail(sku, detailHref, confirmed.id, index))
    products.push({
      id,
      sku,
      name: 'Work light ' + sku,
      categoryPath: ['Lighting', shape],
      certifications: [mark],
      powerLabel: watts + ' W',
      moqLabel: 'Ask for quantities',
      detailHref,
    })
  }
  const children = [
    { id: 'linear', name: 'Linear', count: 3 },
    { id: 'round', name: 'Round', count: 1 },
  ]
  const categories = [{ id: 'lighting', name: 'Lighting', count: 4, children }]
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'catalog-lights')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const demo = buildDemoCompileInput()
  const releaseId = 'lighting-catalog'
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    baseUrl,
    tenantId,
    releaseId,
    today: now().toISOString().slice(0, 10),
    trustLevel: 'T1',
    site: { ...demo.site, pages: [...demo.site.pages, ...pages] },
    confirmedFacts: await catalogFacts.readerForTenant(tenantId).getMany(factIds),
    buyerPages: { catalog: { products, categories, certificationFilters: ['CE', 'IECEx'] } },
  })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, files, trustLevel: 'T1', servingState: 'NORMAL' })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function read(url: URL, mime: string) {
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, url.pathname).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  const parser = new DOMParser()
  const catalogUrl = new URL('/products', baseUrl)
  const catalog = parser.parseFromString(await read(catalogUrl, 'text/html'), 'text/html')
  const src = only(catalog, 'script[defer][src^="/assets/buyer."]').getAttribute('src')
  if (!src) throw Error('Missing compiled buyer script')
  const script = await read(new URL(src, catalogUrl), 'application/javascript')
  const digest = createHash('sha256').update(script).digest('hex').slice(0, 12)
  expect(src).toBe('/assets/buyer.' + digest + '.js')
  expect(script).toBe(files[src.slice(1)]?.content)
  runInNewContext(script, { document: catalog, window: {}, fetch: network }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } })

  const input = only(catalog, 'input[type="search"][data-catalog-search]')
  const linear = only(catalog, 'button[data-cat-filter="Linear"]')
  const ce = only(catalog, 'button[data-cert-filter="ce"]')
  const iec = only(catalog, 'button[data-cert-filter="iecex"]')
  function query(value: string) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  function results(...skus: string[]) {
    const cards = Array.from(catalog.querySelectorAll('[data-catalog-card]')).filter((card) => !card.hidden)
    expect(cards.map((c) => only(c, '.bt-mono').textContent?.trim())).toEqual(skus)
    expect(Number.parseInt(only(catalog, '#catalog-count[role="status"]').textContent ?? '', 10)).toBe(skus.length)
    return cards
  }
  async function follow(sku: string, power: string) {
    const [card] = results(sku)
    if (!card) throw Error('No matching card')
    expect(card.textContent).toContain(power)
    const link = only(card, 'a.bt-btn-primary').getAttribute('href')
    const target = new URL(link ?? '', catalogUrl)
    expect(target.href).toBe(baseUrl + '/products/' + sku.toLowerCase())
    const page = parser.parseFromString(await read(target, 'text/html'), 'text/html')
    expect(only(page, 'main h1').textContent).toBe(sku)
    expect(only(page, 'main th[scope="row"]').textContent).toBe('Rated power')
    expect(only(page, 'main td').textContent).toBe(power)
    const action = only(page, 'main .hero-actions a')
    expect(action.textContent).toBe('Ask about ' + sku)
    const anchor = new URL(action.getAttribute('href') ?? '', target)
    expect(anchor.href).toBe(target.href + '#inquiry')
    const section = only(page, anchor.hash)
    expect(only(section, 'h2').textContent).toBe('Ask about ' + sku)
    const form = only(section, 'form[action="/_api/inquiry"]')
    expect(only(form, 'input[type="checkbox"][name="consent"][required]').checked).toBe(false)
  }

  results('HB-12', 'HB-120', 'HB-48', 'WK-72')
  query('  hB-  ')
  results('HB-12', 'HB-120', 'HB-48')
  linear.click()
  expect(linear.getAttribute('aria-pressed')).toBe('true')
  results('HB-12', 'HB-120')
  // The letters "ce" in IECEx must not make it a CE match.
  ce.click()
  expect(ce.getAttribute('aria-pressed')).toBe('true')
  await follow('HB-12', '12 W')
  query('HB-120')
  results()
  query('hb-')
  results('HB-12')
  iec.click()
  expect([ce, iec].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
  await follow('HB-120', '120 W')
  iec.click()
  results('HB-12', 'HB-120')
  linear.click()
  expect([linear, ce, iec].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false'])
  results('HB-12', 'HB-120', 'HB-48')
  query('')
  results('HB-12', 'HB-120', 'HB-48', 'WK-72')
  expect(network).not.toHaveBeenCalled()
})
