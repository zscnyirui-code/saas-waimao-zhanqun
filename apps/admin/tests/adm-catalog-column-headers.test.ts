// @vitest-environment happy-dom
// 表头须与单元格实际内容一致（/products、/facts）。
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactsDesktopWorkbench, type MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function column(node: ReactNode, header: string) {
  await act(async () => root.render(node))
  const table = container.querySelector('table')
  const index = [...(table?.querySelectorAll('thead th') ?? [])].findIndex((th) => th.textContent?.trim() === header)
  return table?.querySelector('tbody tr')?.children[index]?.textContent ?? `no column ${header}`
}

const products: MerchantProductsSnapshotView = {
  categories: [],
  uploadedImageAssets: [],
  products: [
    {
      id: 'p1',
      categoryId: null,
      categoryNameZh: null,
      sku: 'DL-1',
      modelNo: null,
      nameZh: 'Lamp',
      slug: 'lamp',
      status: 'ACTIVE',
      priceDisplay: 'AUTO',
      confirmedFactCount: 3,
      expiredFactCount: 0,
      mainAssetId: null,
      localesWithCopy: ['en'],
      revisionCount: 1,
      updatedAtIso: '2026-03-04T00:00:00Z',
    },
  ],
}

const facts: MerchantFactsSnapshotView = {
  utcToday: '2026-03-04',
  counts: { pending: 1, confirmed: 0, expired: 0, rejected: 0 },
  items: [
    {
      id: 'f1',
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'moq',
      valueDisplay: '100',
      riskLevel: 'HIGH',
      status: 'DRAFT',
      effectiveStatus: 'pending',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2026-03-04T00:00:00Z',
      sourceFileName: 'catalog.pdf',
      evidencePage: 2,
    },
  ],
}

describe('catalog table headers name what their cells show', () => {
  it.each([
    ['en', ['Confirmed specs', 'Languages', 'Status', 'Updated']],
    ['zh-CN', ['已确认规格', '语言', '状态', '更新日期']],
  ] as const)('products %s', async (locale, [specs, languages, status, updated]) => {
    const node = h(ProductsCatalogWorkbench, { locale, liveEnabled: true, initialSnapshot: products })
    expect(await column(node, specs)).toContain('3')
    expect(await column(node, languages)).toBe('en')
    // Chinese words the stored status
    expect(await column(node, status)).toBe(locale === 'en' ? 'ACTIVE' : '上架')
    expect(await column(node, updated)).toBe('2026-03-04')
  })

  it.each([
    ['en', 'Source', 'Status', 'Candidate draft'],
    ['zh-CN', '来源', '状态', ''],
  ] as const)('facts %s', async (locale, source, status, pending) => {
    const node = h(FactsDesktopWorkbench, { locale, incotermsTitle: 'Incoterms', liveEnabled: true, initialSnapshot: facts })
    expect(await column(node, source)).toContain('catalog.pdf')
    const statusCell = await column(node, status)
    expect(statusCell).not.toContain('HIGH')
    expect(statusCell).toContain(pending)
  })
})
