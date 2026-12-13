// B1-02/08/09, B6-01/03: registered in-memory CSV -> industry suggestions -> merchant choices -> typed candidates.
// Column selection is not confirmation of a fact for publication.
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const csvText = [
  '型号,Net Weight (g),额定功率（kW）,Capacity,接触食品材质',
  'Kettle-A,1250,1.5,1.2,"待核实,供应商一"',
  '',
  'Kettle-B,2 kg,1800 W,1.8 L,待核实',
  'Kettle-A,1400,1.7,1.5,待核实',
].join('\r\n')

it('offers kitchen-specific attributes only in the kitchen pack, keeping global weight and appliance power', () => {
  const parser = createIntakeParserEngine()
  const registry = createDefaultIndustryRegistry()
  function suggest(subcategoryCode: string) {
    const columns = parser.suggestTableColumnMappings({ registry, packCode: 'appliance', subcategoryCode, csvText })
    return Object.fromEntries(columns.map((column) => [column.headerName, column.suggestedAttributeKey]))
  }
  const common = { 'Net Weight (g)': 'weight', '额定功率（kW）': 'rated_power' }
  expect(suggest('kitchen_appliance')).toMatchObject({ ...common, Capacity: 'capacity', 接触食品材质: 'food_contact_material' })
  expect(suggest('personal_care')).toMatchObject({ ...common, Capacity: null, 接触食品材质: null })
})

it('keeps only the selected specifications with standard units and physical CSV coordinates through candidate screening', () => {
  const parser = createIntakeParserEngine()
  const bytes = new TextEncoder().encode(csvText)
  const tenantId = 'kitchen-fixture'
  const file = parser.inspectAndRegisterUpload({
    tenantId,
    fileName: 'kettle-catalog.csv',
    declaredMime: 'text/csv',
    sizeBytes: bytes.byteLength,
    headerBytes: bytes,
    bodyTextOrBytes: bytes,
    categoryHint: 'PRODUCT_CATALOG',
  })
  expect(file).toMatchObject({ tenantId, detectedFormat: 'csv', category: 'PRODUCT_CATALOG' })
  expect(file.id).toBeTruthy()
  const sheet = {
    registry: createDefaultIndustryRegistry(),
    packCode: 'appliance',
    subcategoryCode: 'kitchen_appliance',
    csvText: new TextDecoder().decode(bytes),
  }
  const suggestions = parser.suggestTableColumnMappings(sheet)
  // The merchant leaves the food-contact material unconfirmed even though the dictionary recognises it.
  const confirmedMapping: Record<string, string> = {}
  for (const header of ['Net Weight (g)', '额定功率（kW）', 'Capacity']) {
    const key = suggestions.find((column) => column.headerName === header)?.suggestedAttributeKey
    if (!key) throw new Error('Missing suggestion for ' + header)
    confirmedMapping[header] = key
  }
  const result = parser.importProductTable({ ...sheet, tenantId, fileId: file.id, modelColumn: '型号', confirmedMapping })
  expect(result.discardedWithoutProvenance).toBe(0)
  expect(result.modelGroups).toHaveLength(2)
  const variants = new Map(result.modelGroups.map((group) => [group.modelCode, group.variantCount]))
  expect(variants).toEqual(
    new Map([
      ['Kettle-A', 2],
      ['Kettle-B', 1],
    ]),
  )

  const candidates = result.modelGroups.flatMap((group) => group.facts)
  expect(candidates).toHaveLength(9)
  expect(candidates.some((fact) => fact.attributeKey === 'food_contact_material')).toBe(false)
  const { accepted, discardedCount } = parser.filterValidCandidateFacts(candidates)
  expect(discardedCount).toBe(0)
  expect(accepted).toHaveLength(9)
  const byCell = new Map(accepted.map((fact) => [fact.provenance.rowOrRegion, fact]))
  // The skipped blank line still counts. On line 4, explicit kg and W supersede the g and kW headers.
  for (const [line, model, kg, watts, litres] of [
    [2, 'Kettle-A', 1.25, 1500, 1.2],
    [4, 'Kettle-B', 2, 1800, 1.8],
    [5, 'Kettle-A', 1.4, 1700, 1.5],
  ] as const) {
    for (const [header, attributeKey, n, unit] of [
      ['Net Weight (g)', 'weight', kg, 'kg'],
      ['额定功率（kW）', 'rated_power', watts, 'W'],
      ['Capacity', 'capacity', litres, 'L'],
    ] as const) {
      const cell = 'row:' + line + ':' + header
      expect(byCell.get(cell), cell).toMatchObject({
        tenantId,
        subjectType: 'PRODUCT',
        subjectRef: model,
        attributeKey,
        value: { t: 'number', n, unit },
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: file.id, rowOrRegion: cell },
      })
    }
  }
})
