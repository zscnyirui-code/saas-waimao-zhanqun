// The merchant can tell which facts stay with them.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InternalFactLabel } from '@/components/internal-fact-label'
import { isInternalFact } from '@/lib/fact-evidence-rule'

const html = (attributeKey: string, name: string, locale: string) => renderToStaticMarkup(createElement(InternalFactLabel, { attributeKey, name, locale }))

describe('internal fact label', () => {
  it('marks a fact by its key or its typed name', () => {
    expect(html('x_bom_cost', 'x_bom_cost', 'en')).toContain('Internal, not shown to buyers')
    expect(html('x_attr_h1', '出厂成本价', 'zh-CN')).toContain('内部信息，不对买家显示')
  })
  it.each(['internal_diameter_mm', 'internal_memory', 'freight_cost', 'purchase_unit', 'supplier_warranty', 'safety_margin_mm', 'gross_weight_kg'])(
    'leaves %s unmarked',
    (key) => expect(html(key, key, 'en')).not.toContain('Internal'),
  )

  it.each([
    ...[
      'Suppliers',
      'Gross margins',
      'Buying price',
      'Cost, USD',
      'Vendors',
      'Profits',
      'Commissions',
      'Rebates',
      'Purchasing price',
      'Landed price',
      'Factory price',
    ],
    ...[
      '毛利率',
      '供货商',
      '拿货价',
      '毛利',
      '净利率',
      '供货价',
      '提成',
      '返点',
      '回扣',
      '加价率',
      'Einkaufspreis',
      'Lieferant',
      'Marge',
      'Proveedor',
      'Costo',
      'Coste',
      'Margen',
    ],
    ...['Internal price', 'internal_cost_usd', 'Internal note', 'BOM cost', '成本价', '供应商'],
    ...['供货厂家', '上游工厂', 'Internal remark', '内部备注', '1688 link', '1688链接'],
  ])('rule: %s stays with the merchant', (name) => expect(isInternalFact('x_a', { en: name })).toBe(true))

  it.each([
    ...['Internal volume (L)', 'Internal dimensions', 'Minimum purchase quantity', '最小采购量', 'Supplier type', 'Shipping cost', 'Margin of error'],
    ...['Internal diameter', 'internal_memory', 'Freight cost', 'Purchase unit', 'Supplier warranty', 'Safety margin', 'Gross weight', 'Sample cost'],
    ...['Low cost', 'Low-cost', '低成本设计', 'Model 1688', 'Cost-effective design', '运费成本', '供应商保修', 'Costume size', 'Profile'],
  ])('rule: %s is public', (name) => expect(isInternalFact('x_a', { en: name })).toBe(false))

  it("takes the merchant's own choice over the words", () => {
    expect(isInternalFact('x_bom_cost', null, true)).toBe(false)
    expect(isInternalFact('x_a', { en: 'Dealer tier' }, false)).toBe(true)
  })
})
