// @vitest-environment happy-dom
// #807 M08：仅在合成 DOM 中操作原本地首页草稿卡片；无账号、上传、发布或渠道调用。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/mobile/products/messages/en.json'
import zhCN from '@/app/mobile/products/messages/zh-CN.json'
import { MobileProductsPublishCard } from '@/app/mobile/products/mobile-products-publish'

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM.setViewport({ width: 390, height: 844 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

function get<T extends HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
const expo = () => get<HTMLButtonElement>('li button[aria-pressed]')
const consent = () => get<HTMLInputElement>('input[type=checkbox][data-mobile-publish-field=consent]')
const submit = () => get<HTMLButtonElement>('[data-mobile-publish-action=submit]')
const saved = () => host.querySelector('[data-mobile-publish-status=saved]')

async function click(control: HTMLButtonElement | HTMLInputElement) {
  expect(control.disabled).toBe(false)
  await act(async () => control.click())
}

for (const locale of ['zh-CN', 'en'] as const) {
  const copy = locale === 'en' ? en : zhCN
  async function render() {
    await act(async () => root.render(h(MobileProductsPublishCard, { locale })))
  }
  function state(visible: boolean) {
    expect(expo().getAttribute('aria-pressed')).toBe(String(visible))
    expect(expo().textContent).toBe(visible ? copy.toggleExpoShow : copy.toggleExpoHide)
  }
  function unconfirmed() {
    expect(saved()).toBeNull()
    expect.soft(consent().checked).toBe(false)
    expect.soft(submit().disabled).toBe(true)
  }
  async function confirmAndSave() {
    await click(consent())
    expect(consent().checked).toBe(true)
    expect(saved()).toBeNull()
    await click(submit())
    expect(saved()?.getAttribute('role')).toBe('status')
    expect(saved()?.textContent).toBe(copy.savedStatus)
  }
  it(locale + ' · 初始和手动取消确认均禁用，原双语说明、草稿按钮和编辑器入口保留', async () => {
    await render()
    state(false)
    unconfirmed()
    expect(consent().closest('label')?.textContent).toContain(copy.consentCheckbox)
    expect(submit().textContent).toBe(copy.submitAction)
    expect(submit().type).toBe('button')
    expect(host.querySelector('a[href="/editor"]')?.textContent).toBe(copy.openEditor)
    expect(host.querySelector('a[href="/seo"]')?.textContent).toBe(copy.openSeo)
    await confirmAndSave()
    await click(consent())
    unconfirmed()
  })
  it(locale + ' · 同值重绘与焦点变化不撤销当前内容的有效确认或本地反馈', async () => {
    await render()
    await confirmAndSave()
    expo().focus()
    await render()
    state(false)
    expect(consent().checked).toBe(true)
    expect(submit().disabled).toBe(false)
    expect(saved()?.textContent).toBe(copy.savedStatus)
  })
  it(locale + ' · 已确认但尚未保存时改变可见性，旧勾选不再代表当前草稿', async () => {
    await render()
    await click(consent())
    expect(submit().disabled).toBe(false)
    await click(expo())
    state(true)
    unconfirmed()
  })
  it.each([false, true])(locale + ' · 展会区块原可见性 %s：已保存后切换须再次勾选，之后原本地保存可用', async (visible) => {
    await render()
    if (visible) await click(expo())
    state(visible)
    await confirmAndSave()
    await click(expo())
    state(!visible)
    unconfirmed()
    await confirmAndSave()
    state(!visible)
  })
  it(locale + ' · 隐藏→显示→再隐藏，不能恢复先前勾选或保存提示', async () => {
    await render()
    await confirmAndSave()
    await click(expo())
    state(true)
    await click(expo())
    state(false)
    unconfirmed()
  })
}
