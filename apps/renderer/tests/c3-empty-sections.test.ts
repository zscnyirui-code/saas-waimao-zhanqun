// @vitest-environment happy-dom
/// <reference lib="dom" />
// A section with nothing in it leaves nothing on the page: not even its padding, which buyers saw as a blank strip. The
// site's own stylesheet over the storefront's own markup, on the page and on the editor canvas.
import type { ComponentData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { type BlockRenderContext, renderBlock } from '../src/block-html.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { buildCanvasCss, buildThemeCss } from '../src/storefront-css.ts'

const { site, theme } = buildDemoCompileInput()
const lamp = { id: 'lamp', sku: 'L-1', name: 'Lamp', summary: '', image: null, detailHref: '/products/lamp' }
const context = {
  ...{ settings: site.settings, locale: 'en', theme, pagesById: new Map(), assets: new Map(), publicProductsById: new Map([['lamp', lamp]]) },
  ...{ productSpecRows: () => [], certificateNames: () => [], siteInquiryHref: () => null, basketAddLabel: '', canonicalUrl: '' },
} as unknown as BlockRenderContext

const hidden = (css: string, type: string, props: object): boolean => {
  document.body.innerHTML = `<main class="site-main">${renderBlock({ type, props: { id: 'x', ...props } } as ComponentData, context)}</main>`
  const section = document.querySelector('.site-main > section')
  if (!section) throw new Error(`${type} drew nothing`)
  const selectors = [...css.matchAll(/^([^{}@]+) \{ display: none; \}$/gm)].map((rule) => String(rule[1]))
  return selectors.some((selector) => section.matches(selector))
}

describe.each([
  ['the published page', buildThemeCss(theme, site.settings)],
  ['the editor canvas', buildCanvasCss(theme, undefined, '.page')],
])('on %s', (_where, css) => {
  it.each([
    ['FactoryStats', { items: [] }],
    ['CategoryGrid', { items: [] }],
    ['RelatedProducts', { productIds: [] }],
  ])('%s with nothing in it takes no room', (type, props) => {
    expect(hidden(css, type, props)).toBe(true)
  })

  it.each([
    ['FactoryStats', { items: [{ label: 'Lines', value: '6' }] }],
    ['FactoryStats', { title: 'Our factory', items: [] }],
    ['CategoryGrid', { items: [{ name: 'Lamps' }] }],
    ['CategoryGrid', { title: 'What we make', items: [] }],
    ['RelatedProducts', { productIds: ['lamp'] }],
  ])('%s shows once it has something: %o', (type, props) => {
    expect(hidden(css, type, props)).toBe(false)
  })
})
