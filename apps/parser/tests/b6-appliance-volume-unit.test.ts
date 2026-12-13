// B6-01/03 & B1-08/09. The same L/mL pair has opposite standard units
// in two existing appliance categories. Only explicitly mapped columns enter the facts.
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const cases = [
  {
    subcategoryCode: 'kitchen_appliance',
    key: 'capacity',
    header: '额定容量（mL）',
    standardHeader: 'Capacity (L)',
    bare: 'Capacity',
    source: 'mL',
    target: 'L',
    raw: '1500',
    converted: 1.5,
    standard: '2.25',
    standardValue: 2.25,
  },
  {
    subcategoryCode: 'cleaning_appliance',
    key: 'dust_bin_capacity_ml',
    header: 'Dust Bin Capacity (L)',
    standardHeader: '尘盒容量（mL）',
    bare: 'Dust Bin Capacity',
    source: 'L',
    target: 'mL',
    raw: '0.6',
    converted: 600,
    standard: '450',
    standardValue: 450,
  },
] as const
const tenantId = 'fixture-volumes',
  fileId = 'fixture-appliance-sheet',
  model = '0007aB'
const weight = 'Net Weight (g)',
  lead = 'Lead Time (weeks)'
const number = (n: number, unit: string) => ({ t: 'number', n, unit })

for (const entry of ['csvText', 'rows'] as const) {
  for (const spec of cases) {
    const { subcategoryCode, key, header, standardHeader, bare, source, target, raw, converted, standard, standardValue } = spec
    const category = { registry: createDefaultIndustryRegistry(), packCode: 'appliance', subcategoryCode }
    const label = entry + ' / ' + key + ' '

    it(label + 'suggests the category-specific attribute and distinguishes source from standard units', () => {
      const parser = createIntakeParserEngine()
      const headers = ['Model', header]
      const input = entry === 'csvText' ? { csvText: headers.join(',') + '\r\n' + model + ',' + raw } : { headers }
      const hints = parser.suggestTableColumnMappings({ ...category, ...input })
      expect(hints[1]).toMatchObject({ headerName: header, suggestedAttributeKey: key, detectedUnit: source, targetStandardUnit: target })
    })

    function imported(column: string, cell: string, selected = true) {
      const parser = createIntakeParserEngine()
      const headers = ['Model', column, weight, lead]
      const csvText = [headers.join(','), '', [model, cell, '1250', '2-3'].join(',')].join('\r\n')
      const rows = [{ Model: model, [column]: cell, [weight]: '1250', [lead]: '2-3' }]
      const confirmedMapping: Record<string, string> = { [weight]: 'weight', [lead]: 'lead_time_days' }
      if (selected) confirmedMapping[column] = key
      const result = parser.importProductTable({
        ...category,
        tenantId,
        fileId,
        modelColumn: 'Model',
        confirmedMapping,
        ...(entry === 'csvText' ? { csvText } : { rows }),
      })
      expect(result.discardedWithoutProvenance).toBe(0)
      expect(result.modelGroups).toMatchObject([{ modelCode: model, variantCount: 1 }])
      const candidates = result.modelGroups.flatMap((group) => group.facts)
      const { accepted, discardedCount } = parser.filterValidCandidateFacts(candidates)
      expect(discardedCount).toBe(0)
      expect(accepted).toHaveLength(selected ? 3 : 2)
      expect(accepted).toStrictEqual(candidates)
      function read(attributeKey: string, name: string) {
        const fact = accepted.find((item) => item.attributeKey === attributeKey)
        expect(fact).toMatchObject({
          tenantId,
          subjectType: 'PRODUCT',
          subjectRef: model,
          provenance: {
            sourceKind: 'UPLOADED_FILE',
            sourceFileId: fileId,
            rowOrRegion: 'row:' + (entry === 'csvText' ? 3 : 1) + ':' + name,
          },
        })
        return fact?.value
      }
      expect(read('weight', weight)).toStrictEqual(number(1.25, 'kg'))
      expect(read('lead_time_days', lead)).toStrictEqual({ t: 'range', min: 14, max: 21, unit: 'days' })
      return selected ? read(key, column) : accepted.find((item) => item.attributeKey === key)
    }

    it(label + 'converts a bare number using the confirmed header unit', () => {
      expect(imported(header, raw)).toStrictEqual(number(converted, target))
    })
    it(label + 'converts an explicit source unit even under a standard-unit header', () => {
      expect(imported(standardHeader, raw + ' ' + source)).toStrictEqual(number(converted, target))
    })
    it(label + 'keeps the explicit standard unit despite a different header', () => {
      expect(imported(header, standard + ' ' + target)).toStrictEqual(number(standardValue, target))
    })
    it(label + 'defaults an unmarked number to its own dictionary unit', () => {
      expect(imported(bare, standard)).toStrictEqual(number(standardValue, target))
    })
    it(label + 'does not select a column on behalf of the merchant or guess an ambiguous quantity', () => {
      expect(imported(header, raw, false)).toBeUndefined()
      const ambiguous = '1 L / 500 mL'
      expect(imported(header, ambiguous)).toStrictEqual({ t: 'text', text: ambiguous })
    })
  }
}
