// B1-08/09, B6-01: the merchant has mapped the columns, not confirmed the facts.
// An identical range in weeks and days must no longer be the same unitless text.
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const category = { registry: createDefaultIndustryRegistry(), packCode: 'lighting', subcategoryCode: 'commercial_lighting' }
const model = '0007aB'
const tenantId = 'fixture-lead-time',
  fileId = 'fixture-delivery-sheet'
const weight = 'Net Weight (g)'
const days = 'Lead Time (days)',
  weeks = 'Lead Time (weeks)',
  plain = 'Lead Time'
const range = (min: number, max: number) => ({ t: 'range', min, max, unit: 'days' })

for (const entry of ['csvText', 'rows'] as const) {
  function extract(header: string, cell: string) {
    const parser = createIntakeParserEngine()
    const columns = ['Model', header, weight]
    const csvText = [columns.join(','), '', [model, cell, '1250'].join(',')].join('\r\n')
    const rows = [{ Model: model, [header]: cell, [weight]: '1250' }]
    const suggestions = parser.suggestTableColumnMappings({ ...category, ...(entry === 'csvText' ? { csvText } : { headers: columns }) })
    expect(suggestions[1]).toMatchObject({
      headerName: header,
      suggestedAttributeKey: 'lead_time_days',
      targetStandardUnit: 'days',
      detectedUnit: header === weeks ? 'weeks' : header === days ? 'days' : null,
    })
    const result = parser.importProductTable({
      ...category,
      ...(entry === 'csvText' ? { csvText } : { rows }),
      tenantId,
      fileId,
      modelColumn: 'Model',
      confirmedMapping: { [header]: 'lead_time_days', [weight]: 'weight' },
    })
    expect(result.discardedWithoutProvenance).toBe(0)
    expect(result.modelGroups).toMatchObject([{ modelCode: model, variantCount: 1 }])
    const candidates = result.modelGroups.flatMap((group) => group.facts)
    expect(candidates).toHaveLength(2)
    const { accepted, discardedCount } = parser.filterValidCandidateFacts(candidates)
    expect(discardedCount).toBe(0)
    expect(accepted).toStrictEqual(candidates)
    const location = (column: string) => ({
      sourceKind: 'UPLOADED_FILE',
      sourceFileId: fileId,
      rowOrRegion: 'row:' + (entry === 'csvText' ? 3 : 1) + ':' + column,
    })
    const subject = { tenantId, subjectRef: model, subjectType: 'PRODUCT' }
    expect(accepted.find((fact) => fact.attributeKey === 'weight')).toMatchObject({
      ...subject,
      provenance: location(weight),
      value: { t: 'number', n: 1.25, unit: 'kg' },
    })
    const lead = accepted.find((fact) => fact.attributeKey === 'lead_time_days')
    expect(lead).toMatchObject({ ...subject, provenance: location(header) })
    return lead?.value
  }

  it.each([
    [weeks, '2-3', 14, 21],
    [days, '2-3', 2, 3],
    [weeks, '2-3 days', 2, 3],
    [days, '2-3 weeks', 14, 21],
    [plain, '4-6 WEEKS', 28, 42],
    [plain, '7-11 days', 7, 11],
  ] as const)(entry + ' converts %s / %s to a typed, closed day range through candidate screening', (header, cell, min, max) => {
    expect(extract(header, cell)).toStrictEqual(range(min, max))
  })

  it.each([
    [plain, '2-3'],
    [weeks, '3-2'],
    [days, '2-'],
    [weeks, '2-3 months'],
    [days, '2-3 cycles'],
    [weeks, '2 days-3 weeks'],
    [days, '2-3 weeks or days'],
    [weeks, '2-3-4'],
    [days, '2-3 week'],
  ] as const)(entry + ' leaves %s / %s as text instead of guessing or losing endpoints', (header, cell) => {
    expect(extract(header, cell)).toStrictEqual({ t: 'text', text: cell })
  })
}

it('does not manufacture a candidate when the original source identifier is missing', () => {
  const sheet = { ...category, tenantId, fileId: '', modelColumn: 'Model', confirmedMapping: { [weeks]: 'lead_time_days' } }
  const result = createIntakeParserEngine().importProductTable({ ...sheet, rows: [{ Model: model, [weeks]: '2-3' }] })
  expect(result.discardedWithoutProvenance).toBe(1)
  expect(result.modelGroups.flatMap((group) => group.facts)).toEqual([])
})
