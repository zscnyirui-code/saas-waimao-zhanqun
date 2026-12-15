// @vitest-environment happy-dom
// D24 (26:1777) : 真实分段控件与抽屉，本地切换不代表载入或写入产品。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CATALOG_COPY, type ProductDetailTabKey } from '@/components/desktop/catalog-data'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

const sections = ['basic', 'specs', 'pricing', 'media', 'locales', 'seo', 'versions'] as const
const offline = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', offline.mockReset().mockRejectedValue(new Error('Unexpected request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(offline).not.toHaveBeenCalled()
})

function button(parent: Element, text: string) {
  const matches = Array.from(parent.querySelectorAll('button')).filter((el) => el.textContent?.trim() === text)
  if (matches.length !== 1 || !matches[0]) throw Error('Expected a single button: ' + text)
  return matches[0]
}

function visibleBody(sheet: Element) {
  // 侧栏另有“版本历史”，标题不能由右栏、分段按钮或全局的“无法保存”代替。
  const bodies = Array.from(sheet.querySelectorAll('section')).filter((el) => !el.closest('aside,[hidden],[aria-hidden=true],.hidden,.sr-only'))
  if (!bodies[0] || bodies.length !== 1) throw Error('Expected one visible detail section')
  return bodies[0]
}

for (const locale of ['zh-CN', 'en'] as const) {
  const { products, common } = CATALOG_COPY[locale]
  const detail = products.detail
  async function open(entry: 'header' | 'table') {
    await act(async () => root.render(h(ProductsCatalogWorkbench, { locale })))
    const trigger = host.querySelector(entry)
    if (!trigger) throw Error('Expected catalog entry ' + entry)
    await act(async () => button(trigger, products.createProduct).click())
    const sheet = document.querySelector<HTMLElement>('[data-slot="sheet-content"][role=dialog]')
    if (!sheet) throw Error('Expected D24')
    const control = sheet.querySelector('[data-slot="segmented-control"]')
    if (!control) throw Error('Expected product sections')
    const group = control
    expect(group.getAttribute('aria-label')).toBe(detail.tabsLabel)
    expect(Array.from(group.querySelectorAll('[role=radio]'), (el) => el.textContent)).toEqual(sections.map((key) => detail.tabs[key]))
    function active(key: ProductDetailTabKey) {
      expect(Array.from(group.querySelectorAll('[role=radio][aria-checked=true]'), (el) => el.textContent)).toEqual([detail.tabs[key]])
    }
    active('specs')
    async function choose(key: ProductDetailTabKey, keyboard = false) {
      const tab = button(group, detail.tabs[key])
      expect(tab.disabled).toBe(false)
      await act(async () => {
        if (!keyboard) return tab.click()
        tab.focus()
        expect(document.activeElement).toBe(tab)
        // happy-dom 不会自动把未拦截的 Enter 转成原生按钮点击。
        const event = (name: string) => new KeyboardEvent(name, { key: 'Enter', bubbles: true, cancelable: true })
        if (tab.dispatchEvent(event('keydown'))) tab.click()
        tab.dispatchEvent(event('keyup'))
      })
      active(key)
    }
    return { sheet, choose }
  }

  function expectSpecs(sheet: Element) {
    const main = visibleBody(sheet)
    expect(main.querySelector('h3')?.textContent).toBe(detail.paramsTitle)
    expect(main.querySelectorAll('[data-slot=data-row]')).toHaveLength(2)
    for (const original of [detail.addFromLedger, detail.paramsEmptyLabel, detail.paramsEmptyValue, detail.factRuleLabel, detail.factRuleValue]) {
      expect(main.textContent).toContain(original)
    }
  }

  it(locale + ' · 默认参数的两行事实引用与原禁用动作保留', async () => {
    const { sheet } = await open('header')
    expectSpecs(sheet)
    for (const label of [detail.save, detail.shareSpec, detail.syncSite]) expect(button(sheet, label).disabled).toBe(true)
  })

  it.each(sections.filter((key) => key !== 'specs'))(locale + ' · %s 只显示当前分区的标题和未接入提示，不能借用参数行', async (key) => {
    const { sheet, choose } = await open('table')
    if (key !== 'basic') await choose('basic')
    await choose(key, key === 'pricing' || key === 'seo')
    const main = visibleBody(sheet)
    const heading = main.querySelector('h1,h2,h3,h4,[role=heading]')
    expect(heading?.textContent?.trim()).toBe(detail.tabs[key])
    expect(heading?.closest('[hidden],[aria-hidden=true],.hidden,.sr-only')).toBeNull()
    const shown = main.cloneNode(true) as Element
    for (const hidden of shown.querySelectorAll('[hidden],[aria-hidden=true],.hidden,.sr-only')) hidden.remove()
    expect(shown.textContent).toMatch(
      locale === 'en'
        ? /not (?:yet )?(?:connected|available|enabled|integrated)|unavailable|isn['’]t (?:yet )?connected/i
        : /未接入|未连接|未开放|未启用|尚未对接|暂不可用/,
    )
    for (const old of [detail.paramsTitle, detail.addFromLedger, detail.paramsEmptyLabel, detail.factRuleLabel]) {
      expect(shown.textContent).not.toContain(old)
    }
    expect(
      shown.querySelector('[data-slot=data-row],a,form,button,input,textarea,select,table,img,video,iframe,[role=button],[contenteditable=true]'),
    ).toBeNull()
  })

  it(locale + ' · 重选不清空，键盘回到参数只有一份原内容', async () => {
    const { sheet, choose } = await open('header')
    await choose('media')
    await choose('media')
    await choose('specs', true)
    expectSpecs(sheet)
    await choose('specs')
    expectSpecs(sheet)
  })

  it(locale + ' · 其他分区不改变侧栏、禁用操作、目录导航或关闭能力', async () => {
    const { sheet, choose } = await open('table')
    const sidebar = sheet.querySelector('aside')?.textContent
    expect(sidebar).toContain(detail.completenessTitle)
    expect(sidebar).toContain(detail.referencesTitle)
    expect(sidebar).toContain(detail.versionsTitle)
    for (const key of sections) {
      await choose(key)
      expect(sheet.querySelector('aside')?.textContent).toBe(sidebar)
      expect(sheet.querySelector('aside [data-slot=stepper]')).toBeTruthy()
      expect(sheet.querySelector('a[href="/products"]')).toBeTruthy()
      for (const label of [detail.shareSpec, detail.syncSite, detail.save]) expect(button(sheet, label).disabled).toBe(true)
    }
    await act(async () => button(sheet, common.close).click())
    expect(document.querySelector('[data-slot=sheet-content]')).toBeNull()
    expect(button(host, products.batchImport).disabled).toBe(false)
  })
}
