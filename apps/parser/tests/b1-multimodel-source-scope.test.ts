// B1-MULTIMODEL-SOURCE-SCOPE (B1-08 / B1-15 / B2-01):
// 旧站 HTML（LEGACY_WEBSITE）与导出键值文本（SPREADSHEET_EXPORT）按显式 Model 分段归属商品候选事实：
//   1) 正序（AB）与逆序（BA）各归本款，完整保留前导零型号文本、数值单位与行级出处（line:N）；
//   2) 歧义项（首个显式型号之前的商品参数、多型号并列声明、空白 Model 重置或通用规格段）不绑具体型号、不猜测或合并，原样挂在来源引用下留待人工复核；
//   3) 单款资料与公司级字段（COMPANY）语义保持不变。
import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const TENANT_ID = 'tenant-b1-multimodel'
const LEGACY_URL = 'https://legacy.example.test/products/led-series.html'
const EXPORT_FILE = 'catalog-kv-export-2026.txt'

interface ModelFixture {
  readonly model: string
  readonly wattage: number
  readonly moq: number
}

const MODEL_A: ModelFixture = { model: '0017-A', wattage: 12, moq: 160 }
const MODEL_B: ModelFixture = { model: '0017-B', wattage: 24, moq: 800 }

function renderLegacyHtml(items: readonly ModelFixture[]): string {
  return items
    .map((item) => `<section class="product-card"><h2>Model: ${item.model}</h2><p>Wattage: ${item.wattage} W</p><p>MOQ: ${item.moq} pcs</p></section>`)
    .join('\n')
}

function renderExportKvText(items: readonly ModelFixture[]): string {
  return items.map((item) => `Model: ${item.model}\nWattage: ${item.wattage} W\nMOQ: ${item.moq} pcs`).join('\n')
}

describe('B1-MULTIMODEL-SOURCE-SCOPE 外部资料按显式型号分段归属商品候选事实', () => {
  it.each([
    {
      label: 'LEGACY_WEBSITE AB 正序',
      sourceKind: 'LEGACY_WEBSITE' as const,
      sourceUrlOrName: LEGACY_URL,
      order: [MODEL_A, MODEL_B] as const,
      raw: renderLegacyHtml([MODEL_A, MODEL_B]),
    },
    {
      label: 'LEGACY_WEBSITE BA 逆序',
      sourceKind: 'LEGACY_WEBSITE' as const,
      sourceUrlOrName: LEGACY_URL,
      order: [MODEL_B, MODEL_A] as const,
      raw: renderLegacyHtml([MODEL_B, MODEL_A]),
    },
    {
      label: 'SPREADSHEET_EXPORT AB 正序',
      sourceKind: 'SPREADSHEET_EXPORT' as const,
      sourceUrlOrName: EXPORT_FILE,
      order: [MODEL_A, MODEL_B] as const,
      raw: renderExportKvText([MODEL_A, MODEL_B]),
    },
    {
      label: 'SPREADSHEET_EXPORT BA 逆序',
      sourceKind: 'SPREADSHEET_EXPORT' as const,
      sourceUrlOrName: EXPORT_FILE,
      order: [MODEL_B, MODEL_A] as const,
      raw: renderExportKvText([MODEL_B, MODEL_A]),
    },
  ])('$label：按显式 Model 分段各归本款，保留前导零型号文本、数值单位与逐行出处', ({ sourceKind, sourceUrlOrName, order, raw }) => {
    const parser = createIntakeParserEngine()
    const facts = parser.importExternalSource({
      tenantId: TENANT_ID,
      sourceKind,
      sourceUrlOrName,
      rawHtmlOrText: raw,
    })

    expect(facts).toHaveLength(6)
    const [first, second] = order

    expect(
      facts.map((f) => ({
        subjectType: f.subjectType,
        subjectRef: f.subjectRef,
        attributeKey: f.attributeKey,
        value: f.value,
        provenance: f.provenance,
      })),
    ).toStrictEqual([
      {
        subjectType: 'PRODUCT',
        subjectRef: first.model,
        attributeKey: 'model_number',
        value: { t: 'text', text: first.model },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:1' },
      },
      {
        subjectType: 'PRODUCT',
        subjectRef: first.model,
        attributeKey: 'wattage',
        value: { t: 'number', n: first.wattage, unit: 'W' },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:2' },
      },
      {
        subjectType: 'PRODUCT',
        subjectRef: first.model,
        attributeKey: 'moq',
        value: { t: 'number', n: first.moq, unit: 'pcs' },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:3' },
      },
      {
        subjectType: 'PRODUCT',
        subjectRef: second.model,
        attributeKey: 'model_number',
        value: { t: 'text', text: second.model },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:4' },
      },
      {
        subjectType: 'PRODUCT',
        subjectRef: second.model,
        attributeKey: 'wattage',
        value: { t: 'number', n: second.wattage, unit: 'W' },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:5' },
      },
      {
        subjectType: 'PRODUCT',
        subjectRef: second.model,
        attributeKey: 'moq',
        value: { t: 'number', n: second.moq, unit: 'pcs' },
        provenance: { sourceKind, sourceUrl: sourceUrlOrName, rowOrRegion: 'line:6' },
      },
    ])
  })

  it('多款资料中的歧义项（首款前的公共参数、并列多型号行、空白 Model 或通用规格段）不绑定具体型号、不猜测或合并，保留出处留待复核', () => {
    const parser = createIntakeParserEngine()

    const htmlFacts = parser.importExternalSource({
      tenantId: TENANT_ID,
      sourceKind: 'LEGACY_WEBSITE',
      sourceUrlOrName: LEGACY_URL,
      rawHtmlOrText: [
        '<h1>LX900 Industrial Series</h1>',
        '<p>Input Voltage: 220 V</p>',
        '<section><h2>Model: 0017-A</h2><p>Wattage: 12 W</p></section>',
        '<section><h2>Model: 0017-B</h2><p>Wattage: 24 W</p></section>',
        '<section><h2>Model: 0017-A / 0017-B</h2><p>Warranty: 36 months</p></section>',
      ].join('\n'),
    })

    expect(htmlFacts.map((f) => [f.subjectType, f.subjectRef, f.attributeKey, f.value, f.provenance.rowOrRegion])).toStrictEqual([
      ['PRODUCT', LEGACY_URL, 'input_voltage', { t: 'number', n: 220, unit: 'V' }, 'line:2'],
      ['PRODUCT', '0017-A', 'model_number', { t: 'text', text: '0017-A' }, 'line:3'],
      ['PRODUCT', '0017-A', 'wattage', { t: 'number', n: 12, unit: 'W' }, 'line:4'],
      ['PRODUCT', '0017-B', 'model_number', { t: 'text', text: '0017-B' }, 'line:5'],
      ['PRODUCT', '0017-B', 'wattage', { t: 'number', n: 24, unit: 'W' }, 'line:6'],
      ['PRODUCT', LEGACY_URL, 'model_number', { t: 'text', text: '0017-A / 0017-B' }, 'line:7'],
      ['PRODUCT', LEGACY_URL, 'warranty_months', { t: 'number', n: 36, unit: 'months' }, 'line:8'],
    ])

    const kvFacts = parser.importExternalSource({
      tenantId: TENANT_ID,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrName: EXPORT_FILE,
      rawHtmlOrText: [
        'IP Rating: IP65',
        'Model: 0017-B',
        'MOQ: 800 pcs',
        'Model:   ',
        'Color Temperature: 5000 K',
        'Model: 0017-A',
        'MOQ: 160 pcs',
        'Common Specifications',
        'Warranty: 24 months',
      ].join('\n'),
    })

    expect(kvFacts.map((f) => [f.subjectType, f.subjectRef, f.attributeKey, f.value, f.provenance.rowOrRegion])).toStrictEqual([
      ['PRODUCT', EXPORT_FILE, 'ip_rating', { t: 'enum', code: 'ip65' }, 'line:1'],
      ['PRODUCT', '0017-B', 'model_number', { t: 'text', text: '0017-B' }, 'line:2'],
      ['PRODUCT', '0017-B', 'moq', { t: 'number', n: 800, unit: 'pcs' }, 'line:3'],
      ['PRODUCT', EXPORT_FILE, 'color_temperature_cct', { t: 'number', n: 5000, unit: 'K' }, 'line:5'],
      ['PRODUCT', '0017-A', 'model_number', { t: 'text', text: '0017-A' }, 'line:6'],
      ['PRODUCT', '0017-A', 'moq', { t: 'number', n: 160, unit: 'pcs' }, 'line:7'],
      ['PRODUCT', EXPORT_FILE, 'warranty_months', { t: 'number', n: 24, unit: 'months' }, 'line:9'],
    ])
  })

  it('单款资料（含前置参数与无显式 Model 标题推导）及夹杂的公司级字段（COMPANY）保持原归属不变', () => {
    const parser = createIntakeParserEngine()

    for (const item of [MODEL_A, MODEL_B]) {
      const singleHtml = parser.importExternalSource({
        tenantId: TENANT_ID,
        sourceKind: 'LEGACY_WEBSITE',
        sourceUrlOrName: LEGACY_URL,
        rawHtmlOrText: `<p>Wattage: ${item.wattage} W</p><p>Model: ${item.model}</p><p>MOQ: ${item.moq} pcs</p>`,
      })
      expect(singleHtml.map((f) => [f.subjectType, f.subjectRef, f.attributeKey])).toStrictEqual([
        ['PRODUCT', item.model, 'wattage'],
        ['PRODUCT', item.model, 'model_number'],
        ['PRODUCT', item.model, 'moq'],
      ])
    }

    // 多款页面内夹杂的公司级属性始终归属 COMPANY 与来源地址，不绑具体商品型号
    const mixedCompany = parser.importExternalSource({
      tenantId: TENANT_ID,
      sourceKind: 'LEGACY_WEBSITE',
      sourceUrlOrName: LEGACY_URL,
      rawHtmlOrText: [
        '<p>Model: 0017-A</p>',
        '<p>Wattage: 12 W</p>',
        '<p>Company Size: 180 employees</p>',
        '<p>Model: 0017-B</p>',
        '<p>Main Markets: EU, US</p>',
        '<p>Wattage: 24 W</p>',
      ].join('\n'),
    })
    expect(mixedCompany.map((f) => [f.subjectType, f.subjectRef, f.attributeKey])).toStrictEqual([
      ['PRODUCT', '0017-A', 'model_number'],
      ['PRODUCT', '0017-A', 'wattage'],
      ['COMPANY', LEGACY_URL, 'company_size'],
      ['PRODUCT', '0017-B', 'model_number'],
      ['COMPANY', LEGACY_URL, 'main_markets'],
      ['PRODUCT', '0017-B', 'wattage'],
    ])
  })
})
