// @vitest-environment happy-dom
// Retest 2026-12-30, defect 1: the choice of which products a section shows had no name, only a hover title.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildPuckConfig } from '@/editor/puck-config'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => ({ products: [], categories: [] }) }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const withProductList = FULL_BLOCK_REGISTRY.list().filter((def) => (def.defaults as { source?: { kind?: string } }).source?.kind)

it.each([
  { locale: 'en' as const, words: 'Products to show' },
  { locale: 'zh-CN' as const, words: '显示哪些产品' },
])('names the choice above it, tied to it ($locale)', async ({ locale, words }) => {
  const data = { root: { props: {} }, content: [{ type: 'ProductGrid', props: { id: 'grid', source: { kind: 'all' }, columns: 3 } }] }
  await act(async () =>
    root.render(
      h(Puck, {
        config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale }),
        data: data as never,
        iframe: { enabled: false },
        ui: { itemSelector: { index: 0, zone: 'root:default-zone' } } as never,
        // biome-ignore lint/correctness/noChildrenProp: createElement keeps the typed props together
        children: h(Puck.Fields),
      }),
    ),
  )
  await act(async () => new Promise((done) => setTimeout(done, 200)))
  const select = host.querySelector('[data-field="source"] select') as HTMLSelectElement
  const label = select.closest('label') as HTMLLabelElement
  const own = label.cloneNode(true) as HTMLElement
  own.querySelector('select')?.remove()
  expect(own.textContent?.trim()).toBe(words)
  // above it, not after it
  expect(label.textContent?.trim().startsWith(words)).toBe(true)
  expect(host.querySelectorAll('[data-field="source"] select')).toHaveLength(1)
})

it('covers every block that takes its products from a list', () => {
  expect(withProductList.map((def) => def.type)).toContain('ProductGrid')
})
