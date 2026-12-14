// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-01/03/10, C1-03. Follow the released English index and actual catalogue links.
// This is explicit fact rebinding and local static publication, not the admin publish RPC,
// a search UI, automatic catalogue generation, or an external deployment.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type SearchIndexDocument,
} from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const compareId = 'c7000000-0000-4000-8000-000000000351'
const short = { id: 'c7000000-0000-4000-8000-000000000352', route: '/lamps/tl-12', model: 'TL-12' }
const long = { id: 'c7000000-0000-4000-8000-000000000353', route: '/lamps/tl-120', model: 'TL-120' }
type Lamp = typeof short & { productId: string; factId: string }

function pagesFor(a: Lamp, b: Lamp) {
  function page(id: string, route: string, title: string, content: unknown[]): CompileInput['site']['pages'][number] {
    const en = { root: { props: { title } }, content }
    return { id, route, type: 'CUSTOM', document: { schemaVersion: 1, locales: { en } } }
  }
  const comparison = {
    type: 'ComparisonTable',
    props: {
      id: 'compare',
      _v: 2,
      title: 'Order quantities',
      columns: [a.model, b.model],
      rows: [{ feature: 'MOQ', values: [{ $fact: a.factId }, { $fact: b.factId }] }],
      highlightRecommended: false,
      showUnitRow: false,
    },
  }
  // The merchant lists the high-capacity model first, opposite to the comparison columns.
  const items = [b, a].map((p) => ({ id: p.productId, name: p.model, specSummary: { $fact: p.factId }, link: { kind: 'page', pageId: p.id } }))
  const catalog = {
    type: 'Catalog',
    props: { id: 'lamps', _v: 1, _variant: 'list-view', title: 'Details', items, filterGroups: [], reviews: [], suggestions: [] },
  }
  function detail(p: Lamp) {
    const source = { kind: 'rows', rows: [{ label: 'MOQ', value: { $fact: p.factId } }] }
    return page(p.id, p.route, p.model, [
      { type: 'Hero', props: { id: 'lamp', _v: 1, headline: p.model, media: { kind: 'none' }, align: 'start' } },
      { type: 'SpecTable', props: { id: 'spec', _v: 1, striped: false, source } },
    ])
  }
  return [page(compareId, '/compare-lamps', 'Compare lamps', [comparison, catalog]), detail(a), detail(b)]
}

// The Worker package has Node types only. Read the delivered HTML in an offline DOM.
interface Area {
  querySelectorAll(selector: string): ArrayLike<Area>
  getAttribute(name: string): string | null
  readonly textContent: string | null
}
declare const DOMParser: { new (): { parseFromString(html: string, mime: 'text/html'): Area } }
function text(area: Area, selector: string) {
  return Array.from(area.querySelectorAll(selector), (node) => node.textContent?.trim())
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('switches the indexed MOQ, comparison, reversed catalogue and linked detail only when the correction is published', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw Error('External requests are not part of this test')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-14T04:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, catalogFacts, siteEngine } = runtime
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.81'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@compare-lamps.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'lamp-owner',
    tenantName: 'Table Lights',
    tenantSlug: 'table-lights',
    idempotencyKey: 'register-table-lights',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const register = (modelCode: string) => catalogFacts.upsertProduct({ tenantId, modelCode, categoryCode: 'lighting', variants: [] }).id
  async function confirm(subjectId: string, n: number, supersededFactId: string | null = null) {
    const value = { t: 'number', n, unit: 'pcs' } as const
    const candidate = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId,
      attributeKey: 'moq',
      sourceKind: 'MERCHANT_INPUT',
      value,
    })
    const receipt = await catalogFacts.confirmFact({ tenantId, actor, factId: candidate.id, confirmedAtIso: now().toISOString() })
    expect(receipt).toMatchObject({ supersededFactId, confirmed: { subjectId, value, status: 'CONFIRMED' } })
    return receipt.confirmed.id
  }
  const first = register(short.model)
  const second = register(long.model)
  expect(first).not.toBe(second)
  const a = { ...short, productId: first, factId: await confirm(first, 500) }
  const b = { ...long, productId: second, factId: await confirm(second, 750) }
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'table-lights')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const demo = buildDemoCompileInput()
  async function version(releaseId: string, lamp: Lamp): Promise<CompileInput> {
    const confirmedFacts = await catalogFacts.readerForTenant(tenantId).getMany([lamp.factId, b.factId])
    const site = { ...demo.site, pages: [...demo.site.pages, ...pagesFor(lamp, b)] }
    return { ...demo, baseUrl, tenantId, releaseId, site, confirmedFacts, trustLevel: 'T1', servingState: 'NORMAL', today: now().toISOString().slice(0, 10) }
  }
  async function publish(input: CompileInput, artifact: CompiledReleaseArtifact) {
    const { releaseId, trustLevel, servingState } = input
    await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel, servingState, files: artifact.files })
  }
  async function read(url: URL, mime: string) {
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, url.pathname).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  async function browse(releaseId: string, current: string, absent: string) {
    expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
    const index = await read(new URL('/search-index.en.json', baseUrl), 'application/json')
    const docs = JSON.parse(index) as SearchIndexDocument[]
    const entries = docs.filter((d) => d.id === 'en:' + compareId)
    const entry = entries[0]
    if (!entry || entries.length !== 1) throw Error('Expected one English comparison entry')
    expect(entry).toMatchObject({ title: 'Compare lamps', locale: 'en', route: '/compare-lamps' })
    expect(entry.excerpt).toContain('TL-12 TL-120 MOQ ' + current + ' 750 pcs')
    expect(entry.excerpt).not.toContain(absent)
    const url = new URL(entry.route, baseUrl)
    const overview = await read(url, 'text/html')
    const doc = new DOMParser().parseFromString(overview, 'text/html')
    expect(text(doc, 'main thead th[scope="col"]')).toEqual(['Feature', short.model, long.model])
    expect(text(doc, 'main tbody th[scope="row"]')).toEqual(['MOQ'])
    expect(text(doc, 'main tbody td')).toEqual([current, '750 pcs'])
    const cards = Array.from(doc.querySelectorAll('main article.catalog-list-item'))
    expect(cards.map((card) => text(card, 'h3'))).toEqual([[long.model], [short.model]])
    async function detail(position: number, model: typeof short, expected: string) {
      const card = cards[position]
      if (!card) throw Error('Missing catalogue row')
      expect(text(card, 'p')).toEqual([expected])
      const links = card.querySelectorAll('a[href]')
      expect(links).toHaveLength(1)
      const target = new URL(links[0]?.getAttribute('href') ?? '', url)
      expect(target.href).toBe(baseUrl + model.route)
      const html = await read(target, 'text/html')
      const detailPage = new DOMParser().parseFromString(html, 'text/html')
      expect(text(detailPage, 'main h1')).toEqual([model.model])
      expect(text(detailPage, 'main th[scope="row"]')).toEqual(['MOQ'])
      expect(text(detailPage, 'main td')).toEqual([expected])
      return html
    }
    return { index, overview, longPage: await detail(0, long, '750 pcs'), shortPage: await detail(1, short, current) }
  }

  const old = await version('lamps-original', a)
  const live = renderer.compileStaticSiteRelease(old)
  await publish(old, live)
  const before = await browse(old.releaseId, '500 pcs', '200 pcs')
  const corrected = { ...a, factId: await confirm(first, 200, a.factId) }
  const next = await version('lamps-corrected', corrected)
  const update = compileIncrementalSiteRelease(live, old, next, renderer.fullBlockRegistry)
  expect(update.mode).toBe('INCREMENTAL')
  expect([...update.recompiledPageIds].sort()).toEqual([compareId, short.id].sort())
  expect(update.reusedPageIds).toContain(long.id)
  expect(await browse(old.releaseId, '500 pcs', '200 pcs')).toEqual(before)
  await publish(next, update.artifact)
  const after = await browse(next.releaseId, '200 pcs', '500 pcs')
  expect(after.longPage).toBe(before.longPage)
  expect(after.shortPage).not.toBe(before.shortPage)
  expect(network).not.toHaveBeenCalled()
})
