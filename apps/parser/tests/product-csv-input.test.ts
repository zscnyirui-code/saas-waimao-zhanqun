import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const category = {
  registry: createDefaultIndustryRegistry(),
  packCode: 'lighting',
  subcategoryCode: 'commercial_lighting',
}

const productSheet = {
  ...category,
  tenantId: 'tenant-lights',
  fileId: 'winter-catalog',
  modelColumn: 'SKU',
  confirmedMapping: { 'Power (kW)': 'wattage' },
}

describe('B1 产品 CSV 原文入口', () => {
  it('带 BOM 的 CSV 表头与原有 headers 入口给出同样的映射与单位建议', () => {
    const engine = createIntakeParserEngine()
    const headers = ['SKU', 'Power (kW)', 'Label, English']
    const csvText = '\uFEFFSKU,"Power (kW)","Label, English"\r\nL1,0.15,Desk lamp\r\n'
    const actual = engine.suggestTableColumnMappings({ ...category, csvText })
    expect(actual).toEqual(engine.suggestTableColumnMappings({ ...category, headers }))
    expect(actual.map((column) => column.headerName)).toEqual(headers)
    expect(actual[1]).toMatchObject({ suggestedAttributeKey: 'wattage', detectedUnit: 'kW', targetStandardUnit: 'W' })
  })

  it('按显式型号列归并变体，保留引号、逗号和换行，出处定位到每条记录的物理起始行', () => {
    const engine = createIntakeParserEngine()
    const csvText =
      '\uFEFFModel,SKU,Power (kW),MOQ\r\n' + '旧名1,"A, ""Pro""\nXL",0.15,100\r\n' + '\r\n' + '旧名2,"A, ""Pro""\nXL",200 W,50\r\n' + '旧名3,B,0.3,20'
    const result = engine.importProductTable({ ...productSheet, csvText })
    const modelCode = 'A, "Pro"\nXL'
    const multi = result.modelGroups.find((group) => group.modelCode === modelCode)
    const single = result.modelGroups.find((group) => group.modelCode === 'B')
    expect(result.modelGroups).toHaveLength(2)
    expect(multi?.variantCount).toBe(2)
    expect(multi?.facts).toHaveLength(2)
    for (const [line, watts] of [
      [2, 150],
      [5, 200],
    ] as const) {
      expect(multi?.facts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            tenantId: productSheet.tenantId,
            subjectRef: modelCode,
            attributeKey: 'wattage',
            value: { t: 'number', n: watts, unit: 'W' },
            provenance: expect.objectContaining({ sourceFileId: productSheet.fileId, rowOrRegion: `row:${line}:Power (kW)` }),
          }),
        ]),
      )
    }
    expect(single).toMatchObject({
      variantCount: 1,
      facts: [{ value: { t: 'number', n: 300, unit: 'W' }, provenance: { rowOrRegion: 'row:7:Power (kW)' } }],
    })
    expect(result.discardedWithoutProvenance).toBe(0)
  })

  it('只导入用户已确认的列，列映射建议本身不会产生事实', () => {
    const engine = createIntakeParserEngine()
    const csvText = 'SKU,Power (kW)\nA,0.15\n'
    const suggestions = engine.suggestTableColumnMappings({ ...category, csvText })
    expect(suggestions[1]?.suggestedAttributeKey).toBe('wattage')
    const result = engine.importProductTable({ ...productSheet, csvText, confirmedMapping: {} })
    expect(result.modelGroups.flatMap((group) => group.facts)).toEqual([])
  })

  it('仅有表头及空白行时返回空结果', () => {
    const result = createIntakeParserEngine().importProductTable({ ...productSheet, csvText: 'SKU,Power (kW)\n\n' })
    expect(result).toMatchObject({ modelGroups: [], discardedWithoutProvenance: 0 })
  })

  it.each([
    ['重复表头', 'SKU,SKU\nA,B'],
    ['空表头', 'SKU,,Power (kW)\nA,x,1'],
  ])('%s 在建议和导入入口均被拒绝', (_label, csvText) => {
    const engine = createIntakeParserEngine()
    const validCsv = 'SKU,Power (kW)\nA,0.1'
    expect(engine.suggestTableColumnMappings({ ...category, csvText: validCsv })).toHaveLength(2)
    expect(engine.importProductTable({ ...productSheet, csvText: validCsv }).modelGroups).toHaveLength(1)
    expect(() => engine.suggestTableColumnMappings({ ...category, csvText })).toThrow()
    expect(() => engine.importProductTable({ ...productSheet, csvText })).toThrow()
  })

  it.each([
    ['引号未闭合', '"A,0.1'],
    ['未引用字段中的引号', 'A"B,0.1'],
    ['闭合引号后的多余字符', '"A"B,0.1'],
    ['缺少一列', 'A'],
    ['多出一列', 'A,0.1,extra'],
  ])('拒绝含有%s的 CSV 记录', (_label, invalidRow) => {
    const engine = createIntakeParserEngine()
    const validCsv = 'SKU,Power (kW)\nGOOD,0.2'
    expect(engine.importProductTable({ ...productSheet, csvText: validCsv }).modelGroups).toHaveLength(1)
    expect(() => engine.importProductTable({ ...productSheet, csvText: `${validCsv}\n${invalidRow}` })).toThrow()
  })

  it('保留 rows 调用的单位换算和从一开始的数据行出处', () => {
    const engine = createIntakeParserEngine()
    const result = engine.importProductTable({ ...productSheet, rows: [{ SKU: 'L1', 'Power (kW)': '0.15' }] })
    expect(result.modelGroups).toMatchObject([
      {
        modelCode: 'L1',
        variantCount: 1,
        facts: [{ value: { t: 'number', n: 150, unit: 'W' }, provenance: { rowOrRegion: 'row:1:Power (kW)' } }],
      },
    ])
  })
})
