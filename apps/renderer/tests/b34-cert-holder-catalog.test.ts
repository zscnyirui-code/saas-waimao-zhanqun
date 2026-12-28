// B2-09: a partner's certificate in the catalog is shown with its holder, and still filters by its own name.

import { describe, expect, it } from 'vitest'
import { renderProductCatalogSearchPage } from '../src/buyer-pages-templates.ts'

describe('catalog certificates', () => {
  it('names the holder in the filter and on the card, and only there where one is given', () => {
    const { html } = renderProductCatalogSearchPage({
      locale: 'en',
      themePreset: 'industrial-catalog',
      brandName: 'Acme',
      legalEntityName: 'Acme Co',
      categories: [],
      products: [{ id: 'p', sku: 'S-1', name: 'Lamp', categoryPath: [], certifications: ['CE', 'ISO 9001'], moqLabel: '', detailHref: '/products/s-1' }],
      certificationFilters: ['CE', 'ISO 9001'],
      certificationHolders: { 'ISO 9001': 'Manufactured by certified partner (Bright Factory Ltd)' },
    })
    const named = 'ISO 9001 · Manufactured by certified partner (Bright Factory Ltd)'
    expect(html.split(named)).toHaveLength(3)
    expect(html).toContain('data-certs="ce|iso 9001"')
    expect(html).toContain('data-cert-filter="iso 9001"')
    expect(html).not.toMatch(/>\s*ISO 9001\s*</)
    expect(html).toMatch(/>CE</)
  })
})
