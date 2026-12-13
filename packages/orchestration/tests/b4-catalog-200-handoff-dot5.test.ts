// B1-08/09 + B4-02/09: explicit in-memory handoff, not a wired upload UI or a production benchmark.
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '@platform/catalog-facts'
import type { AuditEntry } from '@platform/core'
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { createIntakeParserEngine } from '@platform/parser'
import { afterEach, expect, it, vi } from 'vitest'

const count = 200
const tenantId = 'fixture-lamp-batch'
const actor = { type: 'USER', id: 'fixture-catalog-editor' } as const

// Only the exported fixture columns are delimiter-free. The input goes through the real CSV parser.
function byKey(csv: string, key: string) {
  const [header, ...lines] = csv.split(/\r?\n/)
  if (!header) throw new Error('Missing export header')
  const columns = header.split(',')
  expect(lines).toHaveLength(count)
  const indexed = new Map<string, Record<string, string>>()
  for (const line of lines) {
    const cells = line.split(',')
    expect(cells).toHaveLength(columns.length)
    const row = Object.fromEntries(columns.map((name, i) => [name, cells[i] ?? '']))
    const id = row[key]
    if (!id || indexed.has(id)) throw new Error('Missing or duplicate ' + key)
    indexed.set(id, row)
  }
  return indexed
}

afterEach(() => vi.unstubAllGlobals())

it('两百款乱序灯具表手动交接后只移动所选 40 款，目录货号与待确认功率仍逐件对应', { timeout: 190_000 }, async () => {
  const network = vi.fn(() => {
    throw new Error('In-memory catalog only')
  })
  vi.stubGlobal('fetch', network)
  const parser = createIntakeParserEngine()
  const events: AuditEntry[] = []
  const audit = {
    async record(entry: AuditEntry) {
      events.push(entry)
    },
  }
  const catalog = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts: catalog, audit })
  const initial = studio.upsertCategoryNode({ tenantId, code: 'commercial_lighting', names: { en: 'Commercial' }, parentId: null })
  const destination = studio.upsertCategoryNode({ tenantId, code: 'panel_lights', names: { en: 'Panels' }, parentId: initial.id })
  // Coprime stride: all 200 models once. Mix header units and explicitly supplied cell units.
  const input = Array.from({ length: count }, (_, i) => {
    const n = (73 * i + 17) % count
    return { model: 'Lamp-' + String(n).padStart(3, '0'), sku: 'SKU-' + (5400 - n), watts: n + 10, line: i + 2, move: n % 5 === 0 }
  })
  const csv = [
    'Model,SKU,Power (kW),Material',
    ...input.map(({ model, sku, watts }) => [model, sku, watts % 2 === 0 ? watts + ' W' : (watts / 1000).toFixed(3), '"Unselected, example"'].join(',')),
  ].join('\r\n')
  const bytes = new TextEncoder().encode(csv)
  const started = performance.now()
  const file = parser.inspectAndRegisterUpload({
    tenantId,
    fileName: 'lamps.csv',
    declaredMime: 'text/csv',
    categoryHint: 'PRODUCT_CATALOG',
    sizeBytes: bytes.byteLength,
    headerBytes: bytes,
    bodyTextOrBytes: bytes,
  })
  expect(file).toMatchObject({ tenantId, detectedFormat: 'csv', category: 'PRODUCT_CATALOG', sha256: createHash('sha256').update(bytes).digest('hex') })
  const sheet = { registry: createDefaultIndustryRegistry(), packCode: 'lighting', subcategoryCode: initial.code, csvText: new TextDecoder().decode(bytes) }
  const columns = parser.suggestTableColumnMappings(sheet)
  const confirmedMapping: Record<string, string> = {}
  for (const header of ['SKU', 'Power (kW)']) {
    const key = columns.find((c) => c.headerName === header)?.suggestedAttributeKey
    if (!key) throw new Error('Missing mapped column ' + header)
    confirmedMapping[header] = key
  }
  expect(confirmedMapping).toEqual({ SKU: 'model_number', 'Power (kW)': 'wattage' })
  const parsed = parser.importProductTable({ ...sheet, tenantId, fileId: file.id, modelColumn: 'Model', confirmedMapping })
  expect(parsed.discardedWithoutProvenance).toBe(0)
  expect(parsed.modelGroups).toHaveLength(count)
  expect(parsed.modelGroups.every((g) => g.variantCount === 1 && g.facts.length === 2)).toBe(true)
  const { accepted, discardedCount } = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((g) => g.facts))
  expect(discardedCount).toBe(0)
  expect(accepted).toHaveLength(count * 2)
  const skus = new Map(accepted.filter((f) => f.attributeKey === 'model_number').map((f) => [f.subjectRef, f]))
  const powers = new Map(accepted.filter((f) => f.attributeKey === 'wattage').map((f) => [f.subjectRef, f]))
  expect(skus.size).toBe(count)
  expect(powers.size).toBe(count)
  // The operator supplies the SKU to PIM and proposes the power to B2. Join by model, never by row order.
  const ids = new Map<string, string>()
  for (const group of parsed.modelGroups.toReversed()) {
    const sku = skus.get(group.modelCode)
    if (sku?.value.t !== 'text') throw new Error('Missing SKU')
    const product = catalog.upsertProduct({
      tenantId,
      modelCode: group.modelCode,
      categoryCode: initial.code,
      variants: [{ sku: sku.value.text, attributes: {} }],
    })
    ids.set(group.modelCode, product.id)
  }
  expect(new Set(ids.values()).size).toBe(count)
  for (const power of powers.values()) {
    const subjectId = ids.get(power.subjectRef)
    if (!subjectId || !power.provenance.sourceFileId) throw new Error('Unmatched product or file')
    await catalog.createCandidateFact({
      tenantId,
      actor,
      subjectType: power.subjectType,
      subjectId,
      attributeKey: power.attributeKey,
      value: power.value,
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: power.provenance.sourceFileId,
    })
  }
  expect(performance.now() - started).toBeLessThanOrEqual(180_000)
  const before = byKey(studio.exportProductsCatalogCsv(tenantId), 'modelCode')
  const facts = byKey(catalog.exportFactsCsv(tenantId), 'subjectId')
  expect(new Set([...facts.values()].map((f) => f.id)).size).toBe(count)
  const selected: string[] = []
  for (const { model, sku, watts, line, move } of input) {
    const id = ids.get(model)
    if (!id) throw new Error('Missing model ' + model)
    if (move) selected.push(id)
    const provenance = { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id }
    expect(skus.get(model)?.provenance).toMatchObject({ ...provenance, rowOrRegion: 'row:' + line + ':SKU' })
    expect(powers.get(model)?.provenance).toMatchObject({ ...provenance, rowOrRegion: 'row:' + line + ':Power (kW)' })
    expect(before.get(model)).toMatchObject({ id, skus: sku, categoryCode: initial.code, status: 'DRAFT', variantCount: '1' })
    expect(facts.get(id)).toMatchObject({
      tenantId,
      subjectType: 'PRODUCT',
      attributeKey: 'wattage',
      valueType: 'number',
      value: watts + ' W',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: file.id,
      status: 'DRAFT',
      confirmedByUserId: '',
      confirmedAtIso: '',
    })
  }
  expect(selected).toHaveLength(40)
  const moved = await studio.batchOperateProducts({ tenantId, actor, productIds: selected, action: { kind: 'MOVE_CATEGORY', categoryId: destination.id } })
  expect(moved.updatedCount).toBe(40)
  const after = byKey(studio.exportProductsCatalogCsv(tenantId), 'modelCode')
  for (const { model, move } of input) {
    const old = before.get(model)
    expect(after.get(model)).toEqual(move ? { ...old, categoryCode: destination.code } : old)
  }
  expect(byKey(catalog.exportFactsCsv(tenantId), 'subjectId')).toEqual(facts)
  expect(events.filter((e) => e.action === 'catalog.product.batch_operate')).toMatchObject([
    { tenantId, actor, metadata: { kind: 'MOVE_CATEGORY', updatedCount: 40 } },
  ])
  expect(events.filter((e) => e.action === 'fact.propose')).toHaveLength(count)
  expect(events.filter((e) => e.action === 'fact.confirm')).toEqual([])
  expect(network).not.toHaveBeenCalled()
})
