// @vitest-environment happy-dom
// C9-01 / S03：只通过 SeoWorkbench 本地手填草稿检验图的语义。
// 路径均为合成文本；不打开目标、不连接路由或发布器。原始边需要保留，末端预览由当前边推导。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/seo/messages/en.json'
import zh from '@/app/seo/messages/zh-CN.json'
import { SeoWorkbench } from '@/app/seo/seo-workbench'

const a = '/sample-alpha',
  b = '/sample-beta',
  c = '/sample-gamma',
  d = '/sample-delta',
  e = '/sample-epsilon',
  f = '/sample-zeta'
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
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
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
const list = () => get('[data-seo-redirect-list]')
const rows = () => Array.from(list().querySelectorAll('li'))
const texts = () => rows().map((row) => row.textContent ?? '')
const field = (name: 'from' | 'to') => get<HTMLInputElement>('[data-seo-field="redirect-' + name + '"]')
const panel = () => get('[data-seo-panel="redirects"]')
const error = () => panel().querySelector('[data-seo-error=redirect][role=alert]')
async function edit(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw Error('Missing input setter')
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function propose(from: string, to: string) {
  await edit(field('from'), from)
  await edit(field('to'), to)
  const submit = get<HTMLButtonElement>('[data-seo-form=redirect] button[type=submit]')
  expect(submit.disabled).toBe(false)
  await act(async () => submit.click())
  expect(list().querySelector('a,form,iframe')).toBeNull()
}
async function add(from: string, to: string) {
  const count = rows().length
  await propose(from, to)
  expect(error()).toBeNull()
  expect(rows()).toHaveLength(count + 1)
  expect(texts()[0]).toContain(from.trim())
  expect(texts()[0]).toContain(to.trim())
  expect([field('from').value, field('to').value]).toEqual(['', ''])
}
async function remove(index: number) {
  const control = rows()[index]?.querySelector('button')
  if (!control) throw Error('Missing remove control')
  const count = rows().length
  await act(async () => control.click())
  expect(rows()).toHaveLength(count - 1)
}
for (const locale of ['zh-CN', 'en'] as const) {
  const english = locale === 'en'
  const copy = english ? en.redirects : zh.redirects
  async function mount() {
    await act(async () => root.render(h(SeoWorkbench, { locale, initialTab: 'redirects' })))
    expect(rows()).toHaveLength(0)
  }
  function terminal(index: number, from: string, direct: string, last: string) {
    const row = texts()[index]
    expect(row).toContain(from)
    expect(row).toContain(direct)
    expect(row).toContain(last)
    expect(row).toMatch(english ? /final|terminal|effective|resolves? to|preview/i : /最终|末跳|合并后|终点|预览/)
  }
  it(locale + '：直接自循环、无效格式、重复源维持原错误，不污染草稿', async () => {
    await mount()
    await add(a, b)
    const before = texts()
    for (const [from, to, message] of [
      ['sample', c, copy.errorFormat],
      [c, ' ' + c, copy.errorLoop],
      [' ' + a + ' ', d, copy.errorDuplicate],
    ] as const) {
      await propose(from, to)
      expect(error()?.textContent).toBe(message)
      expect(texts()).toEqual(before)
    }
    await add(c, b)
    expect(rows()).toHaveLength(2)
  })
  it(locale + '：重合前缀不是同一节点；切换页签不清空手填规则和逐页标题', async () => {
    await mount()
    await add(a, b + '/child')
    await add(b, a)
    expect(texts()[1]).toContain(b + '/child')
    const snapshot = texts()
    await act(async () => get('#seo-tab-pages').click())
    const title = get<HTMLInputElement>('[data-seo-field=title]')
    await edit(title, 'Local heading')
    await act(async () => get('#seo-tab-redirects').click())
    expect(texts()).toEqual(snapshot)
    await act(async () => get('#seo-tab-pages').click())
    expect(get<HTMLInputElement>('[data-seo-field=title]').value).toBe('Local heading')
  })
  for (const length of [2, 4]) {
    it(locale + '：拒绝 ' + length + ' 跳回环，保留原规则、输入及下一次合法修正', async () => {
      await mount()
      await add(a, b)
      if (length === 4) {
        await add(c, d)
        await add(b, c)
      }
      const tail = length === 2 ? b : d
      const before = texts()
      await propose(' ' + tail + ' ', ' ' + a + ' ')
      expect(texts()).toEqual(before)
      expect(error()?.textContent ?? '').toMatch(english ? /cycle|cyclic|loop/i : /成环|循环|环路|闭环|回环/)
      expect(panel().textContent).not.toContain(copy.addedStatus)
      expect([field('from').value.trim(), field('to').value.trim()]).toEqual([tail, a])
      await add(tail, e)
      terminal(rows().length - 1, a, b, e)
    })
  }
  it(locale + '：尾端后加，两条共享下游的规则同时更新；删除中段后重算，不篡改原目标', async () => {
    await mount()
    await add(a, b)
    await add(e, b)
    await add(' ' + b + ' ', ' ' + c + ' ')
    await add(c, d)
    terminal(3, a, b, d)
    terminal(2, e, b, d)
    terminal(1, b, c, d)
    await remove(1)
    expect(texts()[0]).toContain(c)
    expect(texts()[1]).toContain(e)
    expect(texts()[2]).toContain(a)
    for (const index of [1, 2]) {
      expect(texts()[index]).toContain(b)
      expect(texts()[index]).not.toContain(d)
    }
    await add(b, f)
    terminal(2, e, b, f)
    terminal(3, a, b, f)
  })
  it(locale + '：下游先录入，新增上游后预览末端；删除末端后按原链重算', async () => {
    await mount()
    await add(c, d)
    await add(b, c)
    await add(a, b)
    terminal(0, a, b, d)
    await remove(2)
    terminal(0, a, b, c)
    expect(list().textContent).not.toContain(d)
  })
  it(locale + '：面板明确是本地草稿预览，不导出可点击的路径或承诺线上生效', async () => {
    await mount()
    await add(a, b)
    await add(b, c)
    const copyText = panel().textContent ?? ''
    expect(copyText).toMatch(english ? /local|in memory|this browser|this session/i : /本地|当前浏览器|当前会话|内存/)
    expect(copyText).toMatch(english ? /preview/i : /预览/)
    expect(list().querySelector('a')).toBeNull()
  })
}
