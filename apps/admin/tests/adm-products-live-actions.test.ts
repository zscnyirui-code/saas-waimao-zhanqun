// @vitest-environment happy-dom
// 实时产品页的动作：抽屉编辑不丢文案、不把在售产品留在草稿；批量导入指向可用入口；版本恢复真的写回。
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProductContentWorkbench } from '@/app/products/content-states/product-content-workbench'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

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

const row = {
  id: 'p1',
  categoryId: null,
  categoryNameZh: null,
  sku: 'S-1',
  modelNo: null,
  nameZh: '灯',
  slug: 'lamp',
  status: 'ACTIVE',
  priceDisplay: 'AUTO',
  confirmedFactCount: 0,
  expiredFactCount: 0,
  mainAssetId: null,
  localesWithCopy: ['en'],
  revisionCount: 1,
  updatedAtIso: '2026-12-01T00:00:00.000Z',
}
const stored = { locale: 'en' as const, title: 'Old title', description: 'Old desc', sellingPoints: ['point'], applications: ['road'] }

const click = async (el: Element | null) => {
  if (!el) throw Error('missing element')
  await act(async () => (el as HTMLElement).click())
}
const render = async (el: ReactElement) => act(async () => root.render(el))
const byText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null
async function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)
  if (!input) throw Error('missing ' + selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function editAndSave(copyWriteStatus: number) {
  const writes: Array<[string, Record<string, unknown>]> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      writes.push([`${init?.method} ${url}`, JSON.parse(String(init?.body))])
      if (url.endsWith('/copy/en')) return Response.json({ changed: true }, { status: copyWriteStatus })
      return Response.json({ product: row })
    }),
  )
  await render(
    h(ProductsCatalogWorkbench, {
      locale: 'en',
      liveEnabled: true,
      initialSnapshot: { products: [{ ...row, enCopy: stored }], categories: [], uploadedImageAssets: [] },
    }),
  )
  await click(byText('Edit'))
  expect(document.querySelector<HTMLInputElement>('[data-product-field=copyTitleEn]')?.value).toBe('Old title')
  await type('[data-product-field=copyTitleEn]', 'New title')
  await click(document.querySelector('[data-product-live-action=save]'))
  return writes
}

it('编辑在售产品的英文标题：以已存文案为基线，卖点保留，保存后恢复在售', async () => {
  const writes = await editAndSave(200)
  expect(writes.map(([what]) => what)).toEqual([
    'PATCH /api/merchant/products/p1/basic',
    'PUT /api/merchant/products/p1/copy/en',
    'PATCH /api/merchant/products/p1/basic',
  ])
  expect(writes[0]?.[1]).toEqual({ status: 'DRAFT' })
  expect(writes[1]?.[1]).toEqual({ expected: stored, next: { ...stored, title: 'New title' } })
  expect(writes[2]?.[1]).toMatchObject({ status: 'ACTIVE' })
})

it('文案写入失败时仍把产品恢复为在售，并报错', async () => {
  const writes = await editAndSave(409)
  expect(writes.at(-1)?.[1]).toMatchObject({ status: 'ACTIVE' })
  expect(document.querySelector('[data-product-live-form] [role=alert]')).not.toBeNull()
})

it('实时页的批量导入指向真正会导入的预检页，抽屉里没有无内容的分段', async () => {
  await render(h(ProductsCatalogWorkbench, { locale: 'en', liveEnabled: true }))
  await click(byText('Batch import'))
  expect(document.querySelector('[data-product-batch-link]')?.getAttribute('href')).toBe('/products/new-sku?tab=batch')
  expect(document.querySelector('input[type=file]')).toBeNull()
  await click(document.querySelector('[data-slot=sheet-content] [data-slot=sheet-close]') ?? byText('Close'))
  await click(byText('New product'))
  expect(document.querySelector('[data-slot=sheet-content] [data-slot=segmented-control]')?.closest('[hidden]')).not.toBeNull()
})

it('实时内容页恢复线上版本后保存，名称与上架状态写回', async () => {
  const bodies: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({})
    }),
  )
  const version = (name: string, status: string) => ({
    versionTag: 'v1',
    updatedAtIso: '2026-12-01',
    fields: [
      { fieldKey: 'nameZh', labelZh: '名称', labelEn: 'Name', valueZh: name, valueEn: name },
      { fieldKey: 'status', labelZh: '状态', labelEn: 'Status', valueZh: status, valueEn: status },
    ],
  })
  const packaging = {
    outerCartonDimensionsMm: null,
    grossWeightKg: null,
    netWeightKg: null,
    unitsPerCarton: null,
    container20gpUnits: null,
    container40hqUnits: null,
  }
  const base = { specs: [], packaging, validUntil: null, visibilityScope: 'INTERNAL_QUOTE_ONLY', lifecycleState: 'DRAFT_OFFLINE', draftNote: '' } as const
  const sku = { ...base, skuRef: 'p1', apiTargetId: 'p1', sku: 'S-1', modelNo: '', nameZh: '改过的名称', nameEn: 'Lamp', categoryZh: '', categoryEn: '' }
  await render(
    h(ProductContentWorkbench, {
      locale: 'en',
      live: true,
      initialSkus: [{ ...sku, draftVersion: version('改过的名称', 'DRAFT'), publishedVersion: version('线上名称', 'ACTIVE'), publishedBaseline: base }],
    }),
  )
  expect(host.textContent).toContain('Storefront price display')
  await click(document.querySelector('[data-action=open-restore-dialog]'))
  await click(document.querySelector('[data-action=confirm-restore]'))
  await click(document.querySelector('[data-action=save-content-state]'))
  expect(bodies[0]).toMatchObject({ nameZh: '线上名称', status: 'ACTIVE' })
})
