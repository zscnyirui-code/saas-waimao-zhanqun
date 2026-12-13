// @vitest-environment happy-dom
// #807 M07：仅在合成 DOM 中预览本地草稿；不连接真实通道、不发消息、不访问账号。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/mobile/chat/messages/en.json'
import zhCN from '@/app/mobile/chat/messages/zh-CN.json'
import { MobileChatView } from '@/app/mobile/chat/mobile-chat-view'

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

const input = () => get<HTMLInputElement>('[data-chat-field=message]')
const form = () => get<HTMLFormElement>('[data-chat-form=composer]')
const submit = () => get<HTMLButtonElement>('[data-chat-form=composer] button[type=submit]')
const status = () => host.querySelector('[data-chat-status=draft]')
const quick = (kind: 'spec' | 'inquiry') => get<HTMLButtonElement>('[data-chat-quick=' + kind + ']')
const first = 'Offline sample 01'
async function click(btn: HTMLButtonElement) {
  expect(btn.disabled).toBe(false)
  await act(async () => btn.click())
}
async function type(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing native setter')
  await act(async () => {
    setter.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input().value).toBe(text)
}
// 与原锁一致，经表单提交路径验证阻止页面导航；不模拟真实消息传送。
async function submitForm() {
  const event = new Event('submit', { bubbles: true, cancelable: true })
  await act(async () => {
    form().dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
}

for (const locale of ['zh-CN', 'en'] as const) {
  const english = locale === 'en'
  const copy = english ? en : zhCN
  async function mount() {
    await act(async () => root.render(h(MobileChatView, { locale, initialState: 'empty' })))
    expect(status()).toBeNull()
    expect(get('[data-chat-timeline]').textContent).toContain(copy.emptyTitle)
  }
  function history(...bodies: string[]) {
    const rows = Array.from(host.querySelectorAll('[data-chat-timeline] li'))
    expect(rows).toHaveLength(bodies.length)
    for (const [i, row] of rows.entries()) {
      expect(row.querySelector('p')?.textContent).toMatch(english ? /not sent/i : /未外发/)
      expect(row.querySelector('p:last-child')?.textContent).toBe(bodies[i])
    }
  }
  function confirmed() {
    expect(input().value).toBe('')
    expect(status()?.getAttribute('role')).toBe('status')
    expect(status()?.textContent).toMatch(english ? /local.*preview/i : /本地.*预览/)
    expect(status()?.textContent).toMatch(english ? /nothing sent|not sent|no message.*sent/i : /未(?:实际)?发送|未外发/)
  }
  async function firstPreview() {
    await mount()
    await type('  ' + first + '   ')
    await click(submit())
    history(first)
    confirmed()
  }
  it(locale + ' · 提交按钮明确预览，不许诺自动翻译或发送', async () => {
    await mount()
    const label = get('label[for=mobile-chat-input]').textContent ?? ''
    expect.soft(label).not.toMatch(/自动译|自动翻译|自动发送|auto[- ]?translat|automatically (?:send|translat)/i)
    expect.soft(submit().textContent).toMatch(english ? /preview/i : /预览/)
    expect.soft(submit().textContent).not.toMatch(/^(?:发送|send)\b/i)
    expect(label + ' ' + submit().textContent).toMatch(english ? /local|not sent|no sending|won.t send/i : /本地|未外发|不(?:会)?发送|不外发/)
  })
  it.each(['spec', 'inquiry'] as const)(locale + ' · %s 快捷键说明只填草稿，不宣称已外发或转成业务记录', async (kind) => {
    await mount()
    const btn = quick(kind)
    expect(btn.type).toBe('button')
    expect(btn.className).toContain('min-h-11')
    expect(btn.textContent).toMatch(kind === 'spec' ? (english ? /spec|datasheet/i : /规格/) : english ? /inquir/i : /询盘/)
    expect.soft(btn.textContent).not.toMatch(/^(?:发产品|发送|转正式|已登记|send\b|convert\b|create inquiry\b|log inquiry\b)/i)
    expect(btn.textContent).toMatch(english ? /draft|insert|fill|template|suggested reply/i : /草稿|填入|填充|模板|插入|话术/)
  })
  it(locale + ' · 开始下一条时撤销旧反馈，不提前追加，不擦除前条；明确提交才显示新反馈', async () => {
    await firstPreview()
    const second = 'Offline sample 02'
    await type(second)
    expect.soft(status()).toBeNull()
    history(first)
    await submitForm()
    history(first, second)
    confirmed()
  })
  it.each(['spec', 'inquiry'] as const)(locale + ' · %s 填入后撤下上一次预览反馈，原文仅在再次确认后追加', async (kind) => {
    await firstPreview()
    const body = kind === 'spec' ? copy.quickSpecText : copy.quickInquiryText
    await click(quick(kind))
    expect(input().value).toBe(body)
    expect.soft(status()).toBeNull()
    history(first)
    await click(submit())
    history(first, body)
    confirmed()
  })
  it(locale + ' · 空白校验阻断并关联错误；快捷填入解除错误但没有预览成功标记', async () => {
    await firstPreview()
    await type('   ')
    await submitForm()
    history(first)
    expect(status()).toBeNull()
    const error = get('[role=alert][data-chat-error=message]')
    expect(error.textContent).toBe(copy.composerError)
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(input().getAttribute('aria-describedby')).toBe(error.id)
    await click(quick('spec'))
    expect(input().getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('[data-chat-error=message]')).toBeNull()
    expect(status()).toBeNull()
    history(first)
  })
  it(locale + ' · 演练接管仍可切换，不影响本地历史；原导航和未发送标识保留', async () => {
    await firstPreview()
    const takeover = get<HTMLButtonElement>('[data-chat-action=takeover]')
    expect(takeover.getAttribute('aria-pressed')).toBe('false')
    await click(takeover)
    expect(takeover.getAttribute('aria-pressed')).toBe('true')
    await click(takeover)
    expect(takeover.getAttribute('aria-pressed')).toBe('false')
    history(first)
    expect(get('a[href="/mobile/quotes"]').textContent).toBe(copy.quickSample)
    expect(get('a[href="/live-chat"]').textContent).toBe(copy.desktopViewLink)
    expect(get('a[href="/more"]').textContent).toContain(copy.backToMore)
  })
}
