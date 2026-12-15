// B1-08/09 (#1081): a seller's column choice is not confirmation of a capability.
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const category = { registry: createDefaultIndustryRegistry(), packCode: 'lighting', subcategoryCode: 'commercial_lighting' }
const tenantId = 'fixture-customization',
  fileId = 'fixture-product-sheet'
const oem = '支持 OEM / ODM 定制',
  power = 'Power (kW)'
const key = 'oem_odm_supported'
const headers = ['Model', oem, power]

for (const entry of ['csvText', 'rows'] as const) {
  function read(cells: readonly string[], mapOem = true) {
    const parser = createIntakeParserEngine()
    const rows = cells.map((cell, i) => ({
      Model: i === 0 ? '00123' : '00aB-' + i,
      [oem]: cell,
      [power]: ((18 + i) / 1000).toFixed(3),
    }))
    const csvText = [headers.join(','), '', ...rows.map((row) => [row.Model, row[oem], row[power]].join(','))].join('\r\n')
    const hints = parser.suggestTableColumnMappings({ ...category, ...(entry === 'csvText' ? { csvText } : { headers }) })
    expect(hints[1]).toMatchObject({ headerName: oem, suggestedAttributeKey: key })
    expect(hints[2]).toMatchObject({ headerName: power, suggestedAttributeKey: 'wattage' })
    const confirmedMapping: Record<string, string> = { [power]: 'wattage' }
    if (mapOem) confirmedMapping[oem] = key
    const { modelGroups, discardedWithoutProvenance } = parser.importProductTable({
      ...category,
      tenantId,
      fileId,
      confirmedMapping,
      modelColumn: 'Model',
      ...(entry === 'csvText' ? { csvText } : { rows }),
    })
    expect(discardedWithoutProvenance).toBe(0)
    expect(modelGroups.map((group) => group.modelCode)).toStrictEqual(rows.map((row) => row.Model))
    return modelGroups.map(({ facts, modelCode }, i) => {
      const { accepted, discardedCount } = parser.filterValidCandidateFacts(facts)
      expect(discardedCount).toBe(0)
      expect(accepted).toStrictEqual(facts)
      const origin = (name: string) => ({
        tenantId,
        subjectType: 'PRODUCT',
        subjectRef: modelCode,
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: fileId, rowOrRegion: 'row:' + (i + (entry === 'csvText' ? 3 : 1)) + ':' + name },
      })
      expect(accepted.find((fact) => fact.attributeKey === 'wattage')).toMatchObject({ ...origin(power), value: { t: 'number', n: 18 + i, unit: 'W' } })
      const candidate = accepted.find((fact) => fact.attributeKey === key)
      if (!mapOem || !cells[i]?.trim()) {
        expect(accepted).toHaveLength(1)
        expect(candidate).toBeUndefined()
        return null
      }
      expect(accepted).toHaveLength(2)
      expect(candidate).toMatchObject(origin(oem))
      return candidate?.value
    })
  }

  const yes = { t: 'boolean', b: true },
    no = { t: 'boolean', b: false }
  it(entry + ': 支持 is affirmative, including with surrounding spaces', () => {
    expect(read(['支持', ' 支持 '])).toStrictEqual([yes, yes])
  })
  it(entry + ': 不支持 stays explicitly negative', () => {
    expect(read(['不支持', ' 不支持 '])).toStrictEqual([no, no])
  })
  it(entry + ': an undecided answer remains reviewable text between two distinct models', () => {
    expect(read(['1', ' 待确认 ', '0'])).toStrictEqual([yes, { t: 'text', text: '待确认' }, no])
  })
  it(entry + ': preserve the spelling of a different unknown answer rather than assert a boolean', () => {
    expect(read(['  To Be Confirmed '])).toStrictEqual([{ t: 'text', text: 'To Be Confirmed' }])
  })
  it(entry + ': keep existing boolean vocabulary with case and outer whitespace normalization', () => {
    expect(read([' 是 ', '否', ' YeS ', 'NO', '1', ' 0 ', 'TrUe', ' fAlSe '])).toStrictEqual([yes, no, yes, no, yes, no, yes, no])
  })
  it(entry + ': blank cells have no candidate and do not shift the next power or source row', () => {
    expect(read(['', '   ', '1'])).toStrictEqual([null, null, yes])
  })
  it(entry + ': a suggested but unselected column never yields a customization candidate', () => {
    expect(read(['支持', '不支持', '待确认'], false)).toStrictEqual([null, null, null])
  })
}
