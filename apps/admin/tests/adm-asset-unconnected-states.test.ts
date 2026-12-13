// @vitest-environment happy-dom
// B5-09 / D11 · 真实工作台没有目录查询或选中素材入参；empty 是渲染分支，不是查询成功的空集。
// 仅用合成字节数区分存储信息与条目/引用数。不触发选择器、接触素材或调用网络。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import { CATALOG_COPY, type CatalogViewState } from '@/components/desktop/catalog-data'

let host: HTMLDivElement
let root: Root
const network = vi.fn()
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset())
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(network)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

async function click(button: HTMLButtonElement | undefined | null) {
  if (!button) throw Error('Missing control')
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
}
function get(selector: string) {
  const el = host.querySelector<HTMLElement>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
const filters = ['all', 'product', 'factory', 'certificate', 'video', 'ai', 'unused'] as const
const mode = (index: number) => host.querySelectorAll<HTMLButtonElement>('[data-slot=segmented-control-item]')[index]
const missing =
  /未(?:接入|连接|读取|加载|查询|获取|统计|选定|选择)|尚未|暂不可用|未知|无法(?:显示|获取|查询|核实)|无具体素材|not (?:yet )?(?:connected|available|loaded|retrieved|read|queried|linked|selected)|unknown|unavailable|no (?:specific )?asset (?:is )?selected|not been (?:loaded|queried|retrieved|connected)|isn.t connected/i
const falseEmpty = /素材库(?:当前)?为空|暂无素材|没有素材|还没有素材|asset library is empty|no assets (?:yet|found|available)/i

describe.each(['zh-CN', 'en'] as const)('ADM-ASSET-UNCONNECTED-STATES · %s', (locale) => {
  const copy = CATALOG_COPY[locale]
  const usageTitle = locale === 'en' ? 'Storage usage' : '存储用量'
  async function render(initialState: CatalogViewState = 'empty', usedBytes?: number) {
    await act(async () => root.render(h(AssetsDesktopWorkbench, { locale, usageTitle, initialState, usedBytes })))
  }
  function inspect() {
    return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === copy.assets.inspectSpecButton)
  }
  function checkUnknown(element: Element) {
    expect.soft(element.textContent).not.toMatch(falseEmpty)
    expect.soft(element.textContent).toMatch(missing)
    if (locale === 'en') expect(element.textContent).not.toMatch(/[一-鿿]/)
  }
  it('七类筛选都不宣称已知数量，切换时当前筛选摘要与选中项对应', async () => {
    await render()
    const bar = get('[role=toolbar]')
    const controls = Array.from(bar.querySelectorAll<HTMLButtonElement>('[data-asset-filter]'))
    expect(controls.map((b) => b.dataset.assetFilter)).toEqual(filters)
    for (const control of controls) {
      await click(control)
      expect(controls.filter((b) => b.getAttribute('aria-pressed') === 'true').length).toBe(1)
      expect(control.getAttribute('aria-pressed')).toBe('true')
      const label = control.textContent?.trim()
      if (!label) throw Error('Missing category')
      expect.soft(label).not.toMatch(/\d/)
      const summary = bar.cloneNode(true) as HTMLElement
      for (const button of summary.querySelectorAll('button')) button.remove()
      expect(summary.textContent).toContain(copy.assets.summaryPrefix)
      expect(summary.textContent).toContain(label)
      expect.soft(summary.textContent).not.toMatch(/\d/)
    }
  })
  it('默认网格是未接目录，而不是已确认空库；切换筛选后同样未知', async () => {
    await render()
    const region = inspect()?.closest('section')
    if (!region) throw Error('Missing grid')
    checkUnknown(region)
    await click(host.querySelector<HTMLButtonElement>('[data-asset-filter=unused]'))
    checkUnknown(get('[data-catalog-page=assets-workbench] section'))
  })
  it('列表模式同样不虚报空库，排序仍正常且不产生素材行', async () => {
    await render()
    await click(mode(1))
    const table = get('table')
    const first = table.querySelector('th')
    if (!first) throw Error('Missing sortable heading')
    for (const direction of ['ascending', 'descending', null]) {
      await click(first.querySelector('button'))
      expect(first.getAttribute('aria-sort')).toBe(direction)
    }
    checkUnknown(get('table tbody'))
    expect(table.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(inspect()).toBeDefined()
  })
  it('没有具体素材的规范说明，不把引用反查当作零引用或承诺已实时跟踪', async () => {
    await render()
    await click(inspect())
    const sheet = document.querySelector('[data-slot=sheet-content]')
    if (!sheet) throw Error('Missing policy drawer')
    const refs = Array.from(sheet.querySelectorAll('[data-slot=data-row]')).find((row) => row.textContent?.includes(copy.assets.detailSheet.refsLabel))
    if (!refs) throw Error('Missing reference information')
    expect.soft(refs.textContent).not.toMatch(/\d+\s*(?:处|次|个)?\s*引用|实时追踪|实时跟踪|\d+\s*references?|tracked across|real.time tracking/i)
    expect.soft(refs.textContent).toMatch(missing)
    expect(sheet.textContent).toContain(copy.assets.detailSheet.aiLabel)
    expect(sheet.textContent).toContain(copy.assets.detailSheet.exifLabel)
  })
  it('加载骨架和原出错提示仍可见，切列表再回网格不改变加载态', async () => {
    await render('loading')
    get('[data-slot=skeleton-card]')
    await click(mode(1))
    get('[data-slot=skeleton-table]')
    await click(mode(0))
    get('[data-slot=skeleton-card]')
    await render('error')
    expect(get('[role=alert]').textContent).toContain(copy.common.errorTitle)
    expect(inspect()).toBeUndefined()
  })
  it('原重试仅回默认展示分支，没有新数据就不能宣称查到了空集', async () => {
    await render('error')
    await click(Array.from(host.querySelectorAll('button')).find((button) => button.textContent === copy.common.retry))
    expect(host.querySelector('[role=alert]')).toBeNull()
    expect(inspect()).toBeDefined()
    const region = inspect()?.closest('section')
    if (!region) throw Error('Missing retry result')
    checkUnknown(region)
  })
  it('0 B 与明确给出的非零用量都保留，明细入口可聚焦，不改原生选择器', async () => {
    await render()
    expect(get('header').textContent).toContain('0 B')
    await render('empty', 1536)
    expect(get('header').textContent).toContain('1.5 KB')
    const link = get('a[href="/assets/usage"]')
    expect(link.textContent).toBe(usageTitle)
    link.focus()
    expect(document.activeElement === link).toBe(true)
    expect(host.querySelectorAll('[data-slot=upload-dropzone] input[type=file]')).toHaveLength(1)
  })
})
