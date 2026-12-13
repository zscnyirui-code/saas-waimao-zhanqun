// B1-09, B2-02/03/11/12, C6-11, C7-03. Explicitly match CSV models, record
// scanned usage per bilingual page version and rebind a confirmed change. No auto-sync.
import { createHash, randomUUID } from 'node:crypto'
import { checkFactRefs, scanFactRefs } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createReleaseLifecycleAndAiBuilder } from '@platform/site-engine'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const now = () => new Date('2026-12-13T12:00:00.000Z')
const today = now().toISOString().slice(0, 10)
const locales = ['en', 'zh-CN'] as const
const paths = ['/', '/contact', '/terms', '/privacy', '/kettle-a', '/kettle-b', '/compare']
const bilingual = (path: string) => [path, path === '/' ? '/zh-CN' : '/zh-CN' + path]
const routes = paths.flatMap(bilingual)
const products = ['KA', 'KB'] as const
type Model = (typeof products)[number]
const titles = { en: 'Net weight', 'zh-CN': '净重' }
const trustLevel = 'T1' // local release fixture only

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('matches the corrected CSV fact’s two affected page versions to the four changed buyer routes and no other pages', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Local product releases only')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now })
  const { catalogFacts: ledger, parser, industryRegistry, siteEngine, adapters, tenancy } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
  const ip = '192.0.2.75'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'catalogue@kettles.example.test' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: randomUUID(),
    tenantName: 'Kettle Factory',
    tenantSlug: 'fixture-kettle',
    idempotencyKey: 'kettle-factory-registration',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER' as const, id: owner.userId }
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-kettle')
  expect(hostname).toMatch(/\.test$/)
  const baseUrl = 'https://' + hostname
  const renderer = createStaticSiteRenderer()
  const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  const manager = createReleaseLifecycleAndAiBuilder({
    siteEngine,
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    blockRegistry: renderer.fullBlockRegistry,
    now,
  })
  const reader = ledger.readerForTenant(tenantId)
  const recorder = ledger.usageRecorderForTenant(tenantId)
  const productIds = new Map<string, string>()
  for (const modelCode of products) {
    const item = ledger.upsertProduct({ tenantId, modelCode, categoryCode: 'kitchen_appliance', variants: [{ sku: modelCode, attributes: {} }] })
    productIds.set(modelCode, item.id)
  }
  async function importWeights(fileName: string, rows: readonly [Model, number][]) {
    const header = 'Net Weight (g)'
    const csvText = ['Model,' + header, ...rows.map(([model, g]) => model + ',' + g)].join('\r\n')
    const bytes = new TextEncoder().encode(csvText)
    const file = parser.inspectAndRegisterUpload({
      tenantId,
      fileName,
      declaredMime: 'text/csv',
      categoryHint: 'PRODUCT_CATALOG',
      sizeBytes: bytes.length,
      headerBytes: bytes,
      bodyTextOrBytes: bytes,
    })
    expect(file.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    const sheet = { registry: industryRegistry, packCode: 'appliance', subcategoryCode: 'kitchen_appliance', csvText: new TextDecoder().decode(bytes) }
    const mapping = parser.suggestTableColumnMappings(sheet).find((c) => c.headerName === header)
    expect(mapping).toMatchObject({ suggestedAttributeKey: 'weight', detectedUnit: 'g', targetStandardUnit: 'kg' })
    const parsed = parser.importProductTable({ ...sheet, tenantId, fileId: file.id, modelColumn: 'Model', confirmedMapping: { [header]: 'weight' } })
    const screened = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((group) => group.facts))
    expect(screened.discardedCount).toBe(0)
    expect(screened.accepted).toHaveLength(rows.length)
    const ids = new Map<Model, string>()
    for (const [index, [model, grams]] of rows.entries()) {
      const fact = screened.accepted.find((f) => f.subjectRef === model)
      const subjectId = productIds.get(model)
      if (!fact || !subjectId) throw new Error('Unmatched model ' + model)
      expect(fact).toMatchObject({
        tenantId,
        subjectType: 'PRODUCT',
        attributeKey: 'weight',
        value: { t: 'number', n: grams / 1000, unit: 'kg' },
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: 'row:' + (index + 2) + ':' + header },
      })
      const draft = await ledger.createCandidateFact({
        tenantId,
        actor,
        subjectId,
        subjectType: fact.subjectType,
        attributeKey: fact.attributeKey,
        value: fact.value,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: fact.provenance.sourceFileId,
      })
      expect(draft).toMatchObject({ status: 'DRAFT', sourceFileId: file.id, subjectId })
      ids.set(model, draft.id)
    }
    return {
      fileId: file.id,
      id(model: Model) {
        const id = ids.get(model)
        if (!id) throw new Error('Missing draft for ' + model)
        return id
      },
    }
  }
  const confirm = (factId: string) => ledger.confirmFact({ tenantId, actor, factId, confirmedAtIso: now().toISOString() })
  const first = await importWeights('catalogue.csv', [
    ['KB', 1650],
    ['KA', 1250],
  ])
  for (const model of products)
    expect(await confirm(first.id(model))).toMatchObject({
      supersededFactId: null,
      affectedConsumers: [],
      confirmed: { sourceFileId: first.fileId, status: 'CONFIRMED' },
    })

  const specifications = [
    { route: '/kettle-a', models: ['KA'] },
    { route: '/kettle-b', models: ['KB'] },
    { route: '/compare', models: ['KB', 'KA'] },
  ] as const
  const pageIds = specifications.map(() => randomUUID())
  function pages(aId: string) {
    const refs = { KA: aId, KB: first.id('KB') }
    return specifications.map(({ route, models }, index) => {
      function page(locale: (typeof locales)[number]) {
        const rows = models.map((model) => ({ label: model + ' ' + titles[locale], value: { $fact: refs[model] } }))
        return {
          root: { props: { title: models.join(' / ') } },
          content: [{ type: 'SpecTable', props: { id: 'weights', _v: 1, striped: true, source: { kind: 'rows', rows } } }],
        }
      }
      const id = pageIds[index]
      if (!id) throw new Error('Missing page identity')
      return { id, type: 'CUSTOM' as const, route, document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } }
    })
  }

  async function compile(specVersion: number, custom: ReturnType<typeof pages>) {
    const demo = buildDemoCompileInput()
    const site = { ...demo.site, pages: [...demo.site.pages, ...custom] }
    const releaseId = 'weights-v' + specVersion
    const confirmedFacts = await reader.getMany([...new Set(scanFactRefs(custom).refs.map((r) => r.factId))])
    expect([...confirmedFacts.values()].map((f) => f.status)).toEqual(['CONFIRMED', 'CONFIRMED'])
    const { files } = renderer.compileStaticSiteRelease({ ...demo, baseUrl, tenantId, trustLevel, today, site, confirmedFacts, releaseId })
    return { releaseId, specVersion, files }
  }
  type Release = Awaited<ReturnType<typeof compile>>
  async function publish(release: Release) {
    const result = await manager.publishWithPrewarmAndAutoRollback({ tenantId, hostname, trustLevel, ...release })
    expect(result).toMatchObject({ outcome: 'PUBLISHED_LIVE', activeReleaseId: release.releaseId, smokeResult: { passed: true } })
  }
  function compare(release: Release) {
    const draftPages = routes.map((route) => {
      const file = release.files[route === '/' ? 'index.html' : route.slice(1) + '/index.html']
      if (!file) throw new Error('Missing compiled route: ' + route)
      return { route, contentFingerprint: createHash('sha256').update(file.content).digest('hex') }
    })
    return manager.computeDraftVsLiveDiff({ tenantId, draftSpecVersion: release.specVersion, draftPages })
  }
  async function readLive(releaseId: string, weightA: string) {
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
    const weights = { KA: weightA, KB: '1.65 kg' }
    const result = new Map<string, string>()
    for (const route of routes) {
      const response = await worker.fetch(new Request(baseUrl + route))
      expect(response.status, route).toBe(200)
      const html = await response.text()
      const locale = route.startsWith('/zh-CN') ? 'zh-CN' : 'en'
      expect(html).toContain('<html lang="' + locale + '"')
      const spec = specifications.find((s) => route.endsWith(s.route))
      if (spec) {
        const cells = [...html.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
        expect(cells.map(([, name, value]) => [name, value])).toEqual(spec.models.map((model) => [model + ' ' + titles[locale], weights[model]]))
      }
      result.set(route, html)
    }
    return result
  }

  const original = pages(first.id('KA'))
  const live = await compile(1, original)
  await publish(live)
  const before = await readLive(live.releaseId, '1.25 kg')
  const consumerRoutes = new Map<string, string>()
  for (const page of original) {
    const id = randomUUID()
    const scan = scanFactRefs(page.document)
    expect(scan.malformed).toEqual([])
    expect(scan.refs).toHaveLength(page.route === '/compare' ? 4 : 2)
    await recorder.replaceUsages({ type: 'PAGE_VERSION', id }, scan.refs)
    consumerRoutes.set(id, page.route)
  }
  const update = await importWeights('correction.csv', [['KA', 1400]])
  expect(update.fileId).not.toBe(first.fileId)
  const status = async () => {
    const facts = await reader.getMany([first.id('KA'), first.id('KB'), update.id('KA')])
    return new Map([...facts].map(([id, f]) => [id, { status: f.status, valid_until: f.validUntil }]))
  }
  const pending = await status()
  expect(pending.get(update.id('KA'))?.status).toBe('DRAFT')
  expect(checkFactRefs(original, pending, today)).toEqual([])
  const receipt = await confirm(update.id('KA'))
  expect(receipt).toMatchObject({
    supersededFactId: first.id('KA'),
    confirmed: { sourceFileId: update.fileId, confirmedByUserId: actor.id, subjectId: productIds.get('KA') },
  })
  const impacted = receipt.affectedConsumers
    .map((c) => {
      expect(c.type).toBe('PAGE_VERSION')
      return consumerRoutes.get(c.id)
    })
    .sort()
  expect(impacted).toEqual(['/compare', '/kettle-a'])
  const current = await status()
  expect(current.get(first.id('KA'))?.status).toBe('SUPERSEDED')
  for (const page of original) {
    const row = page.route === '/compare' ? 1 : 0
    const problems = checkFactRefs(page.document, current, today)
    expect(problems).toEqual(
      page.route === '/kettle-b'
        ? []
        : locales.map((locale) => ({
            pointer: '/locales/' + locale + '/content/0/props/source/rows/' + row + '/value',
            factId: first.id('KA'),
            reason: 'not_confirmed',
          })),
    )
  }
  const revised = pages(receipt.confirmed.id)
  expect(checkFactRefs(revised, current, today)).toEqual([])
  const next = await compile(2, revised)
  const summary = compare(next)
  expect(summary).toMatchObject({ hasUnpublishedChanges: true, liveReleaseId: live.releaseId, addedRoutes: [], removedRoutes: [] })
  expect([...summary.modifiedRoutes].sort()).toEqual(['/compare', '/kettle-a', '/zh-CN/compare', '/zh-CN/kettle-a'])
  expect(await readLive(live.releaseId, '1.25 kg')).toEqual(before)
  await publish(next)
  const after = await readLive(next.releaseId, '1.4 kg')
  expect(routes.filter((route) => before.get(route) !== after.get(route)).sort()).toEqual([...summary.modifiedRoutes].sort())
  expect(compare(next)).toMatchObject({ hasUnpublishedChanges: false, liveReleaseId: next.releaseId, addedRoutes: [], removedRoutes: [], modifiedRoutes: [] })
  expect(outbound).not.toHaveBeenCalled()
})
