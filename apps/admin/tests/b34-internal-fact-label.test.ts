// The merchant can tell which facts stay with them.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InternalFactLabel } from '@/components/internal-fact-label'

const html = (attributeKey: string, name: string, locale: string) => renderToStaticMarkup(createElement(InternalFactLabel, { attributeKey, name, locale }))

describe('internal fact label', () => {
  it('marks a fact by its key or its typed name', () => {
    expect(html('x_bom_cost', 'x_bom_cost', 'en')).toContain('Internal, not shown to buyers')
    expect(html('x_attr_h1', '出厂成本价', 'zh-CN')).toContain('内部信息，不对买家显示')
  })
  it.each(['internal_diameter_mm', 'internal_memory', 'freight_cost', 'purchase_unit', 'supplier_warranty', 'safety_margin_mm', 'gross_weight_kg'])(
    'leaves %s unmarked',
    (key) => expect(html(key, key, 'en')).toBe(''),
  )
})
