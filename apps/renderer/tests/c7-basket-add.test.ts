// C7-BASKET-ADD 独立验收测试（Dot3 · D1-02 R2）：
// 本地编译 B06 目录页与 B05 询盘车页，验证真实 ?add=<model> 链接流程：
// 1. 同站从空车先后加入两个不同型号（HB-15、DL-12），两行均能正确读回；
// 2. 分别编辑每行数量后再返回/重载，条目、数量与计数一致，且重复访问 ?add= 不重复累加；
// 3. 浏览器本地存储按站点隔离，不同站点互不串单，且不把买家选择写进公共制品。

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderInquiryBasketPage, renderProductCatalogSearchPage } from '../src/buyer-pages-templates.ts'

interface DomEl {
  src?: string
  type?: string
  value: string
  textContent: string | null
  addEventListener(type: string, fn: (e: { preventDefault(): void }) => void): void
  click(): void
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}

interface DomWin {
  document: {
    documentElement: { innerHTML: string; lang: string }
    body: { innerHTML: string }
    querySelector(sel: string): DomEl | null
    querySelectorAll(sel: string): Iterable<DomEl>
  }
  location: unknown
  history: { replaceState(data: unknown, unused: string, url?: string | null): void }
  localStorage: { clear(): void; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
  Event: new (type: string, init?: Record<string, unknown>) => unknown
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as {
  Window: new (opts?: Record<string, unknown>) => DomWin
}

let domWin: DomWin

function execInlineScript(js: string): void {
  runInNewContext(js, {
    window: domWin,
    document: domWin.document,
    location: domWin.location,
    history: domWin.history,
    localStorage: domWin.localStorage,
    Event: domWin.Event,
    URLSearchParams,
    setTimeout,
    clearTimeout,
  })
}

function renderCatalog(brandName = 'Luminex Lighting') {
  return renderProductCatalogSearchPage({
    locale: 'en',
    themePreset: 'industrial-catalog',
    brandName,
    legalEntityName: `${brandName} Co., Ltd.`,
    categories: [{ id: 'cat-led', name: 'LED', count: 2 }],
    products: [
      {
        id: 'prod-hb-15',
        sku: 'HB-15',
        name: 'LED High Bay 150W',
        categoryPath: ['LED', 'Industrial'],
        powerLabel: '150W',
        certifications: ['CE', 'UL'],
        moqLabel: 'MOQ 50 pcs',
        detailHref: '/products/hb-15',
      },
      {
        id: 'prod-dl-12',
        sku: 'DL-12',
        name: 'LED Downlight 12W',
        categoryPath: ['LED', 'Commercial'],
        powerLabel: '12W',
        certifications: ['CE'],
        moqLabel: 'MOQ 100 pcs',
        detailHref: '/products/dl-12',
      },
    ],
  })
}

function renderEmptyBasket(brandName = 'Luminex Lighting') {
  return renderInquiryBasketPage({
    locale: 'en',
    themePreset: 'industrial-catalog',
    brandName,
    legalEntityName: `${brandName} Co., Ltd.`,
    items: [],
  })
}

function mountArtifact(artifact: { html: string }, url: string): void {
  domWin.history.replaceState(null, '', url)
  domWin.document.documentElement.innerHTML = artifact.html
    .replace(/^<!doctype html>/i, '')
    .replace(/^<html[^>]*>/i, '')
    .replace(/<\/html>\s*$/i, '')
  for (const script of domWin.document.querySelectorAll('script')) {
    if (!script.src && script.type !== 'application/ld+json' && script.textContent) {
      execInlineScript(script.textContent)
    }
  }
}

describe('C7-BASKET-ADD: B06 → B05 目录加入询盘车并保留型号与数量', () => {
  beforeEach(() => {
    domWin = new Window({
      url: 'https://luminex.sites.neutral-host.test/inquiry-basket',
      settings: {
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
        enableJavaScriptEvaluation: false,
        handleDisabledFileLoadingAsSuccess: true,
      },
    })
  })

  it('B06 编译输出包含指向 /inquiry-basket?add=<model> 的真实链接，且公共制品不含买家选择', () => {
    const catalog = renderCatalog()
    expect(catalog.html).toContain('href="/inquiry-basket?add=HB-15"')
    expect(catalog.html).toContain('href="/inquiry-basket?add=DL-12"')

    const emptyBasket = renderEmptyBasket()
    expect(emptyBasket.html).not.toContain('HB-15')
    expect(emptyBasket.html).not.toContain('DL-12')
  })

  it('从空车先后加入 HB-15 和 DL-12，两行均正确读回；分别编辑数量后返回不丢失、不重复累加', () => {
    const catalog = renderCatalog()
    const basket = renderEmptyBasket()
    const doc = domWin.document

    mountArtifact(catalog, '/products')
    const hbLink = doc.querySelector('a[href="/inquiry-basket?add=HB-15"]')
    expect(hbLink).not.toBeNull()
    hbLink?.addEventListener('click', (e) => e.preventDefault())
    hbLink?.click()

    mountArtifact(basket, hbLink?.getAttribute('href') || '/inquiry-basket?add=HB-15')
    let rows = [...doc.querySelectorAll('[data-basket-item]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]?.getAttribute('data-basket-item')).toBe('HB-15')
    expect(rows[0]?.textContent).toContain('LED High Bay 150W')

    mountArtifact(catalog, '/products')
    const dlLink = doc.querySelector('a[href="/inquiry-basket?add=DL-12"]')
    expect(dlLink).not.toBeNull()
    dlLink?.addEventListener('click', (e) => e.preventDefault())
    dlLink?.click()

    mountArtifact(basket, dlLink?.getAttribute('href') || '/inquiry-basket?add=DL-12')
    rows = [...doc.querySelectorAll('[data-basket-item]')]
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.getAttribute('data-basket-item'))).toEqual(['HB-15', 'DL-12'])

    const hbQty = doc.querySelector('[data-basket-item="HB-15"] [data-qty-input]')
    const dlQty = doc.querySelector('[data-basket-item="DL-12"] [data-qty-input]')
    expect(hbQty).not.toBeNull()
    expect(dlQty).not.toBeNull()
    if (hbQty) {
      hbQty.value = '250'
      hbQty.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    }
    if (dlQty) {
      dlQty.value = '140'
      dlQty.dispatchEvent(new domWin.Event('change', { bubbles: true }))
    }

    mountArtifact(basket, '/inquiry-basket')
    rows = [...doc.querySelectorAll('[data-basket-item]')]
    expect(rows).toHaveLength(2)
    expect(doc.querySelector('[data-basket-item="HB-15"] [data-qty-input]')?.value).toBe('250')
    expect(doc.querySelector('[data-basket-item="DL-12"] [data-qty-input]')?.value).toBe('140')
    expect(doc.querySelector('form[data-basket-form] button[type="submit"]')?.textContent).toContain('(2)')

    mountArtifact(basket, '/inquiry-basket?add=HB-15')
    rows = [...doc.querySelectorAll('[data-basket-item]')]
    expect(rows).toHaveLength(2)
    expect(doc.querySelector('[data-basket-item="HB-15"] [data-qty-input]')?.value).toBe('250')
    expect(doc.querySelector('[data-basket-item="DL-12"] [data-qty-input]')?.value).toBe('140')
  })

  it('不同站点的 localStorage 询盘车清单相互隔离', () => {
    const basketA = renderEmptyBasket('Site Alpha')
    const basketB = renderEmptyBasket('Site Beta')
    const doc = domWin.document

    mountArtifact(basketA, '/inquiry-basket?add=HB-15')
    expect([...doc.querySelectorAll('[data-basket-item]')]).toHaveLength(1)

    mountArtifact(basketB, '/inquiry-basket')
    expect([...doc.querySelectorAll('[data-basket-item]')]).toHaveLength(0)

    mountArtifact(basketA, '/inquiry-basket')
    expect([...doc.querySelectorAll('[data-basket-item]')]).toHaveLength(1)
  })
})
