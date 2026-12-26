// The server's answer to /inquiry-basket?add=SKU, for a browser without JavaScript.
import { describe, expect, it } from 'vitest'
import { basketCatalogHtml, basketItemsSlot } from '../../renderer/src/buyer-basket-add.ts'
import { withBasketAdd } from '../src/server-runtime.ts'

const page = `<div>${basketItemsSlot('<div class="bt-card">empty</div>')}</div>${basketCatalogHtml([{ sku: 'AL-100', name: 'Lamp', moq: 5 }], 'Qty')}`
const ask = async (path: string, type = 'text/html; charset=utf-8') =>
  (await withBasketAdd(new Request(`https://shop.example.test${path}`), new Response(page, { headers: { 'content-type': type } }))).text()

describe('basket page asked for a product', () => {
  it('puts an offered SKU on the page, in any language', async () => {
    for (const path of ['/inquiry-basket?add=al-100', '/ar/inquiry-basket/?add=AL-100']) {
      expect(await ask(path)).toContain('data-basket-item="AL-100"')
    }
  })

  it('leaves every other request as it was', async () => {
    for (const path of ['/inquiry-basket?add=OTHER-900', '/inquiry-basket', '/products?add=AL-100']) expect(await ask(path)).toBe(page)
    expect(await ask('/inquiry-basket?add=AL-100', 'application/json')).toBe(page)
  })
})
