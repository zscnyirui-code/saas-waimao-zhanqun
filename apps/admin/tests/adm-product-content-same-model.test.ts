// @vitest-environment happy-dom
// B4-13 /products/content-states: two products with one model number; what is edited and saved must be the chosen one.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { buildInitialContentStateSkus } from '@/app/products/content-states/product-content-model'
import { ProductContentWorkbench } from '@/app/products/content-states/product-content-workbench'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('saves the chosen product when another one carries the same model number', async () => {
  const [base] = buildInitialContentStateSkus('2026-12-17')
  if (!base) throw new Error('no sample record')
  const sent: [string, string][] = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push([url, (JSON.parse(String(init.body)) as { nameZh: string }).nameZh])
    return Response.json({})
  })
  const twin = (id: string, nameZh: string) => ({ ...base, skuRef: id, apiTargetId: id, sku: 'HB-200', nameZh, nameEn: nameZh })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () =>
    root.render(h(ProductContentWorkbench, { locale: 'en', live: true, initialSkus: [twin('p1', 'First lamp'), twin('p2', 'Second lamp')] })),
  )
  const cards = [...host.querySelectorAll<HTMLButtonElement>('[data-sku-selector="HB-200"]')]
  expect(cards).toHaveLength(2)
  await act(async () => cards[1]?.click())
  expect(cards.map((card) => card.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
  await act(async () => host.querySelector<HTMLButtonElement>('[data-action="save-content-state"]')?.click())
  expect(sent).toEqual([['/api/merchant/products/p2/basic', 'Second lamp']])
  await act(async () => root.unmount())
})
