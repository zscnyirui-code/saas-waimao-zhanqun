// B1-08/09 → B2-02/03/12 → C1-03. Synthetic CSV bytes, not a live upload.
// Explicitly match the parser's model references to merchant products before creating file-backed drafts.
import { createHash, randomUUID } from 'node:crypto'
import type { EditorCommand } from '@platform/editor-engine'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const host = 'catalog-handoff.sites.neutral-host.test'
const specs = [
  { model: 'GL-A', line: 4, key: 'wattage', label: 'GL-A power', header: 'Power (kW)', n: 27, unit: 'W' },
  { model: 'GL-A', line: 4, key: 'warranty_months', label: 'GL-A warranty', header: 'Warranty (years)', n: 36, unit: 'months' },
  { model: 'GL-B', line: 2, key: 'wattage', label: 'GL-B power', header: 'Power (kW)', n: 45, unit: 'W' },
  { model: 'GL-B', line: 2, key: 'warranty_months', label: 'GL-B warranty', header: 'Warranty (years)', n: 18, unit: 'months' },
] as const

function home(): PageData {
  const form = coreRegistry.get('InquiryForm')
  if (!form) throw new Error('Missing standard inquiry form')
  return {
    root: { props: { title: 'Panel lights' } },
    content: [
      { type: 'Hero', props: { id: 'hero', headline: 'Panel lights', media: { kind: 'none' }, align: 'start' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact' } },
    ],
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('从两款灯具的原始目录中只接收选定列，换算单位并确认后，买家按型号读到正确功率及质保', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Unexpected network access in catalogue handoff')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T11:00:00.000Z'
  const cluster = createLocalPlatformCluster({ now: () => new Date(confirmedAtIso) })
  const { tenancy, parser, catalogFacts: ledger, industryRegistry, adapters, modelGateway } = cluster.runtime
  expect(adapters.mail.sandbox).toBe(true)
  const modelCall = vi.spyOn(modelGateway, 'invoke')
  const ip = '192.0.2.91'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@lighting-csv.example', ip })
  const { owner, tenant } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'lighting-csv',
    idempotencyKey: 'register-lighting-csv',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  cluster.registerAdminBearerToken(session, { tenantId, userId: owner.userId, locale: 'en' })
  async function rpc(proc: string, input: unknown, status = 200) {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/' + proc, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const result: unknown = await response.json()
    expect(response.status, proc).toBe(status)
    expect(result, proc).toMatchObject({ ok: status === 200 })
    return result
  }
  await rpc('onboarding.startOrResume', { industryCode: 'lighting' })
  await rpc('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  const products = new Map<string, string>()
  for (const modelCode of ['GL-A', 'GL-B']) {
    const item = ledger.upsertProduct({ tenantId, modelCode, categoryCode: 'commercial_lighting', variants: [] })
    products.set(item.modelCode, item.id)
  }
  expect(new Set(products.values()).size).toBe(2)

  // The file order differs from the catalogue and the buyer table. Physical row 3 is blank.
  const bytes = new TextEncoder().encode(
    ['SKU,Power (kW),Warranty (years),Material', 'GL-B,45 W,18 months,"Sample alloy, unverified"', '', 'GL-A,0.027,3,Sample plastic'].join('\r\n'),
  )
  const file = parser.inspectAndRegisterUpload({
    tenantId,
    fileName: 'lighting-specs.csv',
    declaredMime: 'text/csv',
    categoryHint: 'PRODUCT_CATALOG',
    sizeBytes: bytes.byteLength,
    headerBytes: bytes,
    bodyTextOrBytes: bytes,
  })
  expect(file).toMatchObject({ tenantId, detectedFormat: 'csv', category: 'PRODUCT_CATALOG', sha256: createHash('sha256').update(bytes).digest('hex') })
  const sheet = { registry: industryRegistry, packCode: 'lighting', subcategoryCode: 'commercial_lighting', csvText: new TextDecoder().decode(bytes) }
  const suggestions = parser.suggestTableColumnMappings(sheet)
  const mappings = new Map(suggestions.map((column) => [column.headerName, column.suggestedAttributeKey]))
  expect(mappings.get('Material')).toBe('material')
  const confirmedMapping: Record<string, string> = {}
  for (const header of ['Power (kW)', 'Warranty (years)']) {
    const key = mappings.get(header)
    if (!key) throw new Error('Missing mapping for ' + header)
    confirmedMapping[header] = key
  }
  expect(confirmedMapping).toEqual({ 'Power (kW)': 'wattage', 'Warranty (years)': 'warranty_months' })
  const parsed = parser.importProductTable({ ...sheet, tenantId, fileId: file.id, modelColumn: 'SKU', confirmedMapping })
  expect(parsed.discardedWithoutProvenance).toBe(0)
  expect(parsed.modelGroups.map((group) => group.modelCode).sort()).toEqual(['GL-A', 'GL-B'])
  const screened = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((group) => group.facts))
  expect(screened.discardedCount).toBe(0)
  expect(screened.accepted).toHaveLength(4)

  const drafts: Awaited<ReturnType<typeof ledger.createCandidateFact>>[] = []
  for (const fact of screened.accepted) {
    const subjectId = products.get(fact.subjectRef)
    const sourceFileId = fact.provenance.sourceFileId
    if (!subjectId || !sourceFileId) throw new Error('Unmatched product or file')
    const expected = specs.find((spec) => spec.model === fact.subjectRef && spec.key === fact.attributeKey)
    if (!expected) throw new Error('Unselected specification reached intake')
    expect(fact).toMatchObject({
      tenantId,
      subjectType: 'PRODUCT',
      value: { t: 'number', n: expected.n, unit: expected.unit },
      provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: 'row:' + expected.line + ':' + expected.header },
    })
    const draft = await ledger.createCandidateFact({
      tenantId: fact.tenantId,
      actor: { type: 'USER', id: owner.userId },
      subjectType: fact.subjectType,
      subjectId,
      attributeKey: fact.attributeKey,
      value: fact.value,
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId,
    })
    expect(draft).toMatchObject({ status: 'DRAFT', confirmedByUserId: null, sourceFileId: file.id })
    drafts.push(draft)
  }
  expect(ledger.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/)).toHaveLength(5)
  expect(ledger.exportFactsCsv(tenantId)).not.toContain(',material,')
  const reader = ledger.readerForTenant(tenantId)
  for (const productId of products.values()) expect(await reader.confirmedFor('PRODUCT', productId)).toEqual([])
  const rows = specs.map(({ model, key, label }) => {
    const draft = drafts.find((entry) => entry.subjectId === products.get(model) && entry.attributeKey === key)
    if (!draft) throw new Error('Missing catalogue fact for ' + label)
    return { label, value: { $fact: draft.id } }
  })
  expect(new Set(rows.map((row) => row.value.$fact)).size).toBe(4)
  async function confirm(index: number) {
    const spec = specs[index]
    const factId = rows[index]?.value.$fact
    if (!spec || !factId) throw new Error('Expected a product specification')
    const receipt = await rpc('facts.confirm', { factId, confirmedAtIso })
    expect(receipt).toMatchObject({
      data: {
        supersededFactId: null,
        confirmed: {
          id: factId,
          status: 'CONFIRMED',
          subjectType: 'PRODUCT',
          subjectId: products.get(spec.model),
          attributeKey: spec.key,
          value: { t: 'number', n: spec.n, unit: spec.unit },
          sourceFileId: file.id,
          sourceKind: 'FILE_EXTRACTED',
          confirmedByUserId: owner.userId,
          confirmedAtIso,
        },
      },
    })
  }
  for (const index of [2, 0, 3]) await confirm(index)
  const pageId = randomUUID()
  await rpc('editor.createPage', { pageId, pageType: 'HOME', route: '/', locale: 'en', sourceMode: 'TEMPLATE', initialData: home() })
  const command: EditorCommand = {
    kind: 'INSERT_BLOCK',
    locale: 'en',
    index: 1,
    block: { type: 'SpecTable', props: { id: 'lamp-specs', _v: 1, striped: true, source: { kind: 'rows', rows } } },
  }
  await rpc('editor.applyCommand', { pageId, command, viewportMode: 'DESKTOP' })
  const publish = (status = 200) => rpc('site.compileAndPublish', { domainHostname: host, industry: 'lighting' }, status)
  expect(await publish(422)).toMatchObject({ error: { code: 'fact_unconfirmed' } })
  expect(await adapters.edgeKv.resolveHost(host)).toBeNull()
  await confirm(1)
  expect(await adapters.edgeKv.resolveHost(host)).toBeNull()
  const published = await publish()
  const live = await adapters.edgeKv.resolveHost(host)
  if (!live) throw new Error('Missing local site after confirmation')
  expect(live).toMatchObject({ tenantId, hostname: host, releaseId: expect.any(String) })
  expect(published).toMatchObject({ data: { domainHostname: host, releaseId: live.releaseId, storagePrefix: live.storagePrefix } })
  for (const route of ['/', '/en']) {
    const response = await cluster.fetch(new Request('https://' + host + route))
    expect(response.status, route).toBe(200)
    expect(response.headers.get('content-type'), route).toContain('text/html')
    const html = await response.text()
    const cells = [...html.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
    expect(
      cells.map(([, label, text]) => [label, text]),
      route,
    ).toEqual([
      ['GL-A power', '27 W'],
      ['GL-A warranty', '36 months'],
      ['GL-B power', '45 W'],
      ['GL-B warranty', '18 months'],
    ])
    expect(html).not.toMatch(/Sample alloy|Sample plastic|lighting-specs\.csv/)
  }
  expect(network).not.toHaveBeenCalled()
  expect(modelCall).not.toHaveBeenCalled()
})
