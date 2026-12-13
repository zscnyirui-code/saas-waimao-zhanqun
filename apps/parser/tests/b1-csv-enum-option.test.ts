// B1-08/09, B6-02 (#687). The mapping is confirmed by the merchant; the facts are not.
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const category = { registry: createDefaultIndustryRegistry(), packCode: 'lighting', subcategoryCode: 'commercial_lighting' }
const tenantId = 'fixture-mounting',
  fileId = 'fixture-led-sheet'
const mount = '安装方式',
  power = 'Power (kW)',
  lead = 'Lead Time (weeks)'
const headers = ['Model', mount, power, lead, 'Net Weight (g)']
const options = [
  ['recessed', '嵌入式', 'Recessed'],
  ['surface', '吸顶明装', 'Surface Mounted'],
  ['suspended', '吊装', 'Suspended'],
  ['track', '导轨式', 'Track Mounted'],
] as const
const cases = options.flatMap(([code, zh, en]) => [zh, en, code].map((cell) => ({ code, cell })))
const modelAt = (i: number) => '00' + (i + 1) + 'aB'

for (const entry of ['csvText', 'rows'] as const) {
  function read(data: readonly { model: string; cell: string }[], selected = true) {
    const parser = createIntakeParserEngine()
    const rows = data.map(({ model, cell }) => ({ Model: model, [mount]: cell, [power]: '0.018', [lead]: '2-3', 'Net Weight (g)': '1250' }))
    const csvText = [headers.join(','), '', ...rows.map((row) => Object.values(row).join(','))].join('\r\n')
    const hints = parser.suggestTableColumnMappings({ ...category, ...(entry === 'csvText' ? { csvText } : { headers }) })
    expect(hints[1]).toMatchObject({ headerName: mount, suggestedAttributeKey: 'mounting_method' })
    expect(hints[4]).toMatchObject({ suggestedAttributeKey: 'weight' })
    const confirmedMapping: Record<string, string> = { [power]: 'wattage', [lead]: 'lead_time_days' }
    if (selected) confirmedMapping[mount] = 'mounting_method'
    const sheet = parser.importProductTable({
      ...category,
      tenantId,
      fileId,
      modelColumn: 'Model',
      confirmedMapping,
      ...(entry === 'csvText' ? { csvText } : { rows }),
    })
    expect(sheet.discardedWithoutProvenance).toBe(0)
    expect(sheet.modelGroups.map((group) => group.modelCode)).toStrictEqual(data.map((row) => row.model))
    return sheet.modelGroups.map((group) => parser.filterValidCandidateFacts(group.facts))
  }

  for (const [i, { cell, code }] of cases.entries()) {
    it(entry + ': ' + cell + ' → ' + code + ' remains attached to the original model and row after filtering', () => {
      const rows = read(cases.map((item, n) => ({ model: modelAt(n), cell: item.cell })))
      const row = rows[i]
      if (!row) throw new Error('Expected the imported model row')
      const expected = (header: string) => ({
        tenantId,
        subjectType: 'PRODUCT',
        subjectRef: modelAt(i),
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId: fileId, rowOrRegion: 'row:' + (i + (entry === 'csvText' ? 3 : 1)) + ':' + header },
      })
      expect(row.accepted.find((f) => f.attributeKey === 'wattage')).toMatchObject({ ...expected(power), value: { t: 'number', n: 18, unit: 'W' } })
      expect(row.accepted.find((f) => f.attributeKey === 'lead_time_days')).toMatchObject({
        ...expected(lead),
        value: { t: 'range', min: 14, max: 21, unit: 'days' },
      })
      expect(row.accepted.find((f) => f.attributeKey === 'mounting_method')).toMatchObject({ ...expected(mount), value: { t: 'enum', code } })
      expect(row.accepted).toHaveLength(3)
      expect(row.discardedCount).toBe(0)
    })
  }

  it(entry + ': neither a suggested column nor a matching model name selects a mounting method', () => {
    const [row] = read([{ model: 'Surface Mounted', cell: '导轨式' }], false)
    expect(row?.discardedCount).toBe(0)
    expect(row?.accepted.map((f) => f.attributeKey)).toStrictEqual(['wattage', 'lead_time_days'])
    expect(row?.accepted.map((f) => f.subjectRef)).toStrictEqual(['Surface Mounted', 'Surface Mounted'])
  })

  it(entry + ': an unrelated enum code is not guessed to be a registered option', () => {
    const [row] = read([{ model: 'Track Mounted', cell: 'custom_mount' }])
    expect(row?.accepted.find((f) => f.attributeKey === 'mounting_method')).toMatchObject({
      subjectRef: 'Track Mounted',
      value: { t: 'enum', code: 'custom_mount' },
    })
  })
}
