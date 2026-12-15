// B6-01/03 & B1-08/09 (B6-APPLIANCE-SUCTION-UNIT):
// CSV 与 rows 均识别清洁电器 suction_power_pa 表头（Pa / kPa / AW / 无单位）；
// 21 kPa -> 21000 Pa，明示 Pa 不变，单元格单位优先于表头单位，无单位沿用字典默认 Pa；
// AW 保留原单位（或歧义值保留原文待人工复核），绝不误标或强行换算为 Pa；保留型号、文件、行列出处及尘盒容量 L->mL 换算。
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const TENANT_ID = 'tenant-cleaning-suction'
const FILE_ID = 'file-vacuum-catalog-2026'
const DUST_HEADER = 'Dust Bin Capacity (L)'

describe('B6-APPLIANCE-SUCTION-UNIT 清洁电器吸力导入区分 Pa、kPa 与 AW', () => {
  for (const mode of ['csvText', 'rows'] as const) {
    it(`${mode}: 识别清洁电器 suction_power_pa 带单位与无单位表头，且不向其他小家电细分泄露`, () => {
      const parser = createIntakeParserEngine()
      const registry = createDefaultIndustryRegistry()
      const headers = ['Model', '最大吸力（kPa）', 'Suction Power (AW)', 'Suction Power (Pa)', '最大吸力', DUST_HEADER]

      const cleaningHints = parser.suggestTableColumnMappings({
        registry,
        packCode: 'appliance',
        subcategoryCode: 'cleaning_appliance',
        ...(mode === 'csvText' ? { csvText: `${headers.join(',')}\r\nVC-01,21,120,21000,21000,0.65` } : { headers }),
      })

      expect(cleaningHints).toMatchObject([
        { headerName: 'Model' },
        {
          headerName: '最大吸力（kPa）',
          suggestedAttributeKey: 'suction_power_pa',
          detectedUnit: 'kPa',
          targetStandardUnit: 'Pa',
        },
        {
          headerName: 'Suction Power (AW)',
          suggestedAttributeKey: 'suction_power_pa',
          detectedUnit: 'AW',
          targetStandardUnit: 'Pa',
        },
        {
          headerName: 'Suction Power (Pa)',
          suggestedAttributeKey: 'suction_power_pa',
          detectedUnit: 'Pa',
          targetStandardUnit: 'Pa',
        },
        {
          headerName: '最大吸力',
          suggestedAttributeKey: 'suction_power_pa',
          detectedUnit: null,
          targetStandardUnit: 'Pa',
        },
        {
          headerName: DUST_HEADER,
          suggestedAttributeKey: 'dust_bin_capacity_ml',
          detectedUnit: 'L',
          targetStandardUnit: 'mL',
        },
      ])

      const kitchenHints = parser.suggestTableColumnMappings({
        registry,
        packCode: 'appliance',
        subcategoryCode: 'kitchen_appliance',
        ...(mode === 'csvText' ? { csvText: `${headers.join(',')}\r\nKT-01,21,120,21000,21000,0.65` } : { headers }),
      })
      expect(kitchenHints[1]?.suggestedAttributeKey).toBeNull()
      expect(kitchenHints[2]?.suggestedAttributeKey).toBeNull()
    })

    it(`${mode}: 21 kPa->21000 Pa、明示 Pa 不变、单元格优先、无单位沿用 Pa、AW 保留原单位不换算为 Pa，并保留型号/文件/行列出处与尘盒换算`, () => {
      const parser = createIntakeParserEngine()
      const registry = createDefaultIndustryRegistry()

      const scenarios = [
        {
          suctionHeader: '最大吸力（kPa）',
          entries: [
            { model: 'VC-KPA-BARE', suctionCell: '21', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-KPA-PA', suctionCell: '18500 Pa', dustCell: '0.65', expectedSuction: { t: 'number', n: 18500, unit: 'Pa' } },
            { model: 'VC-KPA-AW', suctionCell: '120 AW', dustCell: '0.65', expectedSuction: { t: 'number', n: 120, unit: 'AW' } },
            {
              model: 'VC-KPA-DUAL',
              suctionCell: '21 kPa / 120 AW',
              dustCell: '0.65',
              expectedSuction: { t: 'text', text: '21 kPa / 120 AW' },
            },
          ],
        },
        {
          suctionHeader: 'Suction Power (AW)',
          entries: [
            { model: 'VC-AW-BARE', suctionCell: '120', dustCell: '0.65', expectedSuction: { t: 'number', n: 120, unit: 'AW' } },
            { model: 'VC-AW-KPA', suctionCell: '21 kPa', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-AW-PA', suctionCell: '21000 Pa', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
          ],
        },
        {
          suctionHeader: 'Suction Power (Pa)',
          entries: [
            { model: 'VC-PA-BARE', suctionCell: '21000', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-PA-KPA', suctionCell: '21 kPa', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-PA-AW', suctionCell: '135 AW', dustCell: '0.65', expectedSuction: { t: 'number', n: 135, unit: 'AW' } },
          ],
        },
        {
          suctionHeader: '最大吸力',
          entries: [
            { model: 'VC-NONE-BARE', suctionCell: '21000', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-NONE-KPA', suctionCell: '21 kPa', dustCell: '0.65', expectedSuction: { t: 'number', n: 21000, unit: 'Pa' } },
            { model: 'VC-NONE-AW', suctionCell: '120 AW', dustCell: '0.65', expectedSuction: { t: 'number', n: 120, unit: 'AW' } },
          ],
        },
      ] as const

      for (const scenario of scenarios) {
        const headers = ['Model', scenario.suctionHeader, DUST_HEADER]
        // CSV 首行表头后插入一行空行，核对物理行号（第 3、4... 行）与 rows 索引（第 1、2... 行）准确无偏
        const csvLines = [headers.join(','), '', ...scenario.entries.map((e) => `${e.model},${e.suctionCell},${e.dustCell}`)]
        const rows = scenario.entries.map((e) => ({
          Model: e.model,
          [scenario.suctionHeader]: e.suctionCell,
          [DUST_HEADER]: e.dustCell,
        }))

        const imported = parser.importProductTable({
          registry,
          packCode: 'appliance',
          subcategoryCode: 'cleaning_appliance',
          tenantId: TENANT_ID,
          fileId: FILE_ID,
          modelColumn: 'Model',
          confirmedMapping: {
            [scenario.suctionHeader]: 'suction_power_pa',
            [DUST_HEADER]: 'dust_bin_capacity_ml',
          },
          ...(mode === 'csvText' ? { csvText: csvLines.join('\r\n') } : { rows }),
        })

        expect(imported.discardedWithoutProvenance).toBe(0)
        expect(imported.modelGroups).toHaveLength(scenario.entries.length)

        const allFacts = imported.modelGroups.flatMap((g) => g.facts)
        const { accepted, discardedCount } = parser.filterValidCandidateFacts(allFacts)
        expect(discardedCount).toBe(0)
        expect(accepted).toHaveLength(scenario.entries.length * 2)

        for (const [idx, entry] of scenario.entries.entries()) {
          const expectedLine = mode === 'csvText' ? idx + 3 : idx + 1
          const suctionRowRegion = `row:${expectedLine}:${scenario.suctionHeader}`
          const dustRowRegion = `row:${expectedLine}:${DUST_HEADER}`

          const suctionFact = accepted.find((f) => f.provenance.rowOrRegion === suctionRowRegion)
          expect(suctionFact, `${mode}:${scenario.suctionHeader}:${entry.model}:suction`).toMatchObject({
            tenantId: TENANT_ID,
            subjectType: 'PRODUCT',
            subjectRef: entry.model,
            attributeKey: 'suction_power_pa',
            value: entry.expectedSuction,
            provenance: {
              sourceKind: 'UPLOADED_FILE',
              sourceFileId: FILE_ID,
              rowOrRegion: suctionRowRegion,
            },
          })

          const dustFact = accepted.find((f) => f.provenance.rowOrRegion === dustRowRegion)
          expect(dustFact, `${mode}:${scenario.suctionHeader}:${entry.model}:dust`).toMatchObject({
            tenantId: TENANT_ID,
            subjectType: 'PRODUCT',
            subjectRef: entry.model,
            attributeKey: 'dust_bin_capacity_ml',
            value: { t: 'number', n: 650, unit: 'mL' },
            provenance: {
              sourceKind: 'UPLOADED_FILE',
              sourceFileId: FILE_ID,
              rowOrRegion: dustRowRegion,
            },
          })
        }
      }
    })
  }
})
