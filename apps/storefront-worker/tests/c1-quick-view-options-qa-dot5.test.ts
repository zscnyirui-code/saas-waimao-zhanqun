// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C1-03/05, C7-01. Exercise the published compatibility script, not a browser's
// native commandfor, focus handling, or checkout. All fixtures are synthetic.
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const route = '/sample-pair'
const finishes = ['Sand', 'Graphite']
const shelf = { id: 'shelf', title: 'Shelf lamp', sku: 'ST-42', moq: 240 }
const desk = { id: 'desk', title: 'Desk lamp', sku: 'DK-86', moq: 720 }
type Sample = typeof shelf

// Worker TypeScript runs without the DOM library; describe only the offline nodes we use.
interface BuyerNode {
  querySelectorAll(selector: string): ArrayLike<BuyerNode>
  getAttribute(name: string): string | null
  readonly id: string
  readonly textContent: string | null
  readonly open: boolean
  readonly checked: boolean
  click(): void
  close(): void
}
interface BuyerPage {
  querySelectorAll(selector: string): ArrayLike<BuyerNode>
  getElementById(id: string): BuyerNode | null
}
declare const DOMParser: { new (): { parseFromString(html: string, mime: 'text/html'): BuyerPage } }

function single(area: BuyerPage | BuyerNode, selector: string) {
  const nodes = area.querySelectorAll(selector)
  const node = nodes[0]
  if (nodes.length !== 1 || !node) throw Error('Expected one ' + selector)
  return node
}

function quickView(page: BuyerPage, sample: Sample) {
  const block = page.getElementById(sample.id)
  if (!block) throw Error('Missing published purchase block: ' + sample.id)
  const button = single(block, 'button[data-dialog-open]')
  const dialog = single(block, 'dialog')
  expect(button.getAttribute('command')).toBe('show-modal')
  expect(button.getAttribute('commandfor')).toBe(dialog.id)
  expect(page.getElementById(button.getAttribute('data-dialog-open') ?? '')).toBe(dialog)
  const title = single(dialog, 'h3')
  expect(page.getElementById(dialog.getAttribute('aria-labelledby') ?? '')).toBe(title)
  expect(title.textContent).toBe(sample.title)
  expect(Array.from(dialog.querySelectorAll('dd'), (node) => node.textContent)).toEqual(['SKU: ' + sample.sku, 'MOQ: ' + sample.moq + ' pcs'])
  expect(single(dialog, 'legend').textContent).toBe('Finish')
  const choices = Array.from(dialog.querySelectorAll('input[type="radio"]'))
  expect(choices.map((choice) => choice.getAttribute('value'))).toEqual(finishes)
  function choose(finish: string) {
    const choice = choices.find((item) => item.getAttribute('value') === finish)
    if (!choice) throw Error('Missing finish: ' + finish)
    choice.click()
  }
  function check(open: boolean, selected: string) {
    expect(dialog.open).toBe(open)
    expect(choices.filter((choice) => choice.checked).map((choice) => choice.getAttribute('value'))).toEqual([selected])
  }
  return { open: () => button.click(), close: () => dialog.close(), choose, check }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('shows each sample’s confirmed MOQ and retains independent finish choices across alternate quick views', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', external)
  const now = () => new Date('2026-12-14T00:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, catalogFacts, siteEngine, adapters } = runtime
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.86'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@sample-pair.test' })
  const { owner, tenant } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'sample-owner',
    tenantName: 'Sample Pair',
    tenantSlug: 'sample-pair',
    idempotencyKey: 'sample-pair-register',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  async function register(sample: Sample) {
    const product = catalogFacts.upsertProduct({
      tenantId,
      modelCode: sample.id,
      categoryCode: 'lighting',
      variants: [{ sku: sample.sku, attributes: {} }],
    })
    const draft = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'moq',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: sample.moq, unit: 'pcs' },
    })
    const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: draft.id, confirmedAtIso: now().toISOString() })
    expect(confirmed).toMatchObject({ subjectId: product.id, status: 'CONFIRMED', value: { t: 'number', n: sample.moq, unit: 'pcs' } })
    return {
      type: 'Purchase',
      props: {
        id: sample.id,
        _v: 1,
        _variant: 'quick-view',
        title: sample.title,
        sku: product.variants[0]?.sku,
        moq: { $fact: confirmed.id },
        options: [{ label: 'Finish', values: finishes }],
        terms: [],
        steps: [],
        paymentMethods: [],
      },
    }
  }

  const content = [await register(shelf), await register(desk)]
  const facts = await catalogFacts.readerForTenant(tenantId).getMany(content.map((block) => block.props.moq.$fact))
  expect(facts.size).toBe(2)
  const en = { root: { props: { title: 'Compare sample lamps' } }, content }
  const page = { id: 'c1000000-0000-4000-8000-000000000868', type: 'CUSTOM' as const, route, document: { schemaVersion: 1, locales: { en } } }
  const host = siteEngine.allocatePlatformSubdomain(tenantId, 'sample-pair')
  expect(host).toMatch(/\.test$/)
  const baseUrl = 'https://' + host
  const releaseId = 'sample-comparison'
  const demo = buildDemoCompileInput()
  const site = { ...demo.site, pages: [...demo.site.pages, page] }
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId,
    releaseId,
    baseUrl,
    site,
    today: now().toISOString().slice(0, 10),
    confirmedFacts: facts,
  })
  await siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: demo.trustLevel, servingState: demo.servingState, files: artifact.files })
  expect(await adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  async function read(path: string, mime: string) {
    const url = new URL(path, baseUrl)
    expect(url.origin).toBe(baseUrl)
    const response = await worker.fetch(new Request(url))
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain(mime)
    return response.text()
  }
  const doc = new DOMParser().parseFromString(await read(route, 'text/html'), 'text/html')
  expect(doc.querySelectorAll('dialog')).toHaveLength(2)
  const src = single(doc, 'script').getAttribute('src')
  if (!src || !artifact.hashedInteractiveJsPath) throw Error('Missing quick-view script')
  expect(src).toBe('/' + artifact.hashedInteractiveJsPath)
  const script = await read(src, 'application/javascript')
  expect(script).toBe(artifact.files[artifact.hashedInteractiveJsPath]?.content)
  expect(src).toBe('/assets/site.' + createHash('sha256').update(script).digest('hex').slice(0, 12) + '.js')
  // Use the offline DOM's real button constructor and only this release's renderer-owned asset.
  const buttonType = single(doc, '#shelf button[data-dialog-open]').constructor
  expect('commandForElement' in buttonType.prototype).toBe(false)
  runInNewContext(
    script,
    { document: doc, window: {}, HTMLButtonElement: buttonType, fetch: external },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } },
  )

  const a = quickView(doc, shelf)
  const b = quickView(doc, desk)
  a.check(false, 'Sand')
  b.check(false, 'Sand')
  a.open()
  a.check(true, 'Sand')
  a.choose('Graphite')
  a.check(true, 'Graphite')
  b.check(false, 'Sand')
  a.close()
  b.open()
  b.check(true, 'Sand')
  b.choose('Graphite')
  b.check(true, 'Graphite')
  a.check(false, 'Graphite')
  b.close()
  a.open()
  a.check(true, 'Graphite')
  a.choose('Sand')
  a.check(true, 'Sand')
  b.check(false, 'Graphite')
  a.close()
  b.open()
  a.check(false, 'Sand')
  b.check(true, 'Graphite')
  b.close()
  b.check(false, 'Graphite')
  expect(external).not.toHaveBeenCalled()
})
