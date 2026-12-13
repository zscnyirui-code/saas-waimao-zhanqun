// @vitest-environment happy-dom
// A3-01 · L09/L04 是分步的本地校验。使用真实控件，合成点击与输入；不触及文件、服务器或导航。
// 仅在显式“下一步”拒绝时要求定位；Enter / Space 的浏览器原生激活由断网浏览器另验。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/onboarding/messages/en.json'
import zhCN from '@/app/onboarding/messages/zh-CN.json'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'

const network = vi.fn()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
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

function get<T extends HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}

async function focus(control: HTMLElement) {
  await act(async () => control.focus())
  expect(document.activeElement === control).toBe(true)
}
async function click(control: HTMLButtonElement | HTMLInputElement) {
  expect(control.disabled).toBe(false)
  await focus(control)
  await act(async () => control.click())
}
function next() {
  return get<HTMLButtonElement>('button[data-onboarding-action=next]')
}
function source() {
  return get<HTMLInputElement>('[data-onboarding-field=source-url]')
}
function references(control: Element) {
  return ['aria-describedby', 'aria-errormessage'].flatMap((attr) => (control.getAttribute(attr) ?? '').split(/\s+/)).filter(Boolean)
}
function errorText(text: string) {
  const alert = Array.from(host.querySelectorAll('[role=alert]')).find((node) => node.textContent === text)
  if (!alert) throw Error('Missing error: ' + text)
  return alert
}
function assertError(control: HTMLInputElement, text: string) {
  const error = errorText(text)
  const group = control.closest('fieldset,[role=group]')
  const candidates = group ? [control, group] : [control]
  expect(candidates.some((node) => node.getAttribute('aria-invalid') === 'true')).toBe(true)
  expect(candidates.some((node) => references(node).some((id) => document.getElementById(id) === error))).toBe(true)
}
async function typeAddress(value: string) {
  const field = source()
  await focus(field)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing input setter')
  await act(async () => {
    set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.activeElement === field).toBe(true)
  expect(field.value).toBe(value)
}

describe.each(['zh-CN', 'en'])('ADM-ONBOARDING-ERROR-FOCUS · %s', (locale) => {
  const copy = locale === 'en' ? en : zhCN
  beforeEach(async () => {
    await act(async () => root.render(h(OnboardingWizard, { locale })))
    expect(next().textContent).toBe(copy.actions.next)
  })
  function language(label: string) {
    const control = Array.from(host.querySelectorAll('label'))
      .find((node) => node.textContent?.trim() === label)
      ?.querySelector<HTMLInputElement>('input[type=checkbox]')
    if (!control) throw Error('Missing locale ' + label)
    return control
  }
  async function clearLanguages() {
    const first = language(copy.l09.locales.en)
    const second = language(copy.l09.locales.zhCN)
    expect([first.checked, second.checked, language(copy.l09.locales.zhTW).checked]).toEqual([true, true, false])
    await click(first)
    await click(second)
    expect(document.activeElement === second).toBe(true)
    expect(host.querySelector('[role=alert]')).toBeNull()
    return first
  }
  async function previous() {
    const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === copy.actions.prev)
    if (!button) throw Error('Missing previous step')
    await click(button)
  }

  it('L09 未选语言，显式继续和再次继续均停在第一语言选项，不定位至其他多选题', async () => {
    const first = await clearLanguages()
    for (let attempt = 0; attempt < 2; attempt++) {
      await click(next())
      errorText(copy.l09.localeError)
      expect(host.querySelector('[data-onboarding-step=upload]')).toBeNull()
      expect.soft(document.activeElement === first).toBe(true)
    }
  })
  it('L09 错误与首项或语言组相关联，选择任意有效语言可消除错误并保留纠错焦点', async () => {
    const first = await clearLanguages()
    await click(next())
    assertError(first, copy.l09.localeError)
    const other = language(copy.l09.locales.zhTW)
    await click(other)
    expect(document.activeElement === other).toBe(true)
    expect(host.querySelector('[role=alert],[aria-invalid=true]')).toBeNull()
    expect(references(first).every((id) => document.getElementById(id) !== null)).toBe(true)
    await click(next())
    expect(source().value).toBe('')
  })
  it('L04 旧址失焦只提示，不把用户从下一步拉回；原提示和错误说明都可被字段引用', async () => {
    await click(next())
    await typeAddress('not-a-url')
    await focus(next())
    const field = source()
    assertError(field, copy.l04.urlError)
    expect(references(field)).toContain('onboarding-source-url-hint')
    expect(document.activeElement === next()).toBe(true)
  })
  it('L04 下一步遇已提示的格式错误仍须逐次定位，并原样保留可纠正输入', async () => {
    await click(next())
    await typeAddress('not-a-url')
    for (let attempt = 0; attempt < 2; attempt++) {
      await click(next())
      expect(source().value).toBe('not-a-url')
      assertError(source(), copy.l04.urlError)
      expect.soft(document.activeElement === source()).toBe(true)
    }
  })
  it('已有 L04 旧址错误时返回 L09，只定位至当前步的有效错误目标', async () => {
    await click(next())
    await typeAddress('not-a-url')
    await previous()
    const first = await clearLanguages()
    await click(next())
    errorText(copy.l09.localeError)
    expect(host.querySelector('[data-onboarding-field=source-url]')).toBeNull()
    expect(document.activeElement === first).toBe(true)
  })
  it.each(['', 'https://site.example.invalid', 'http://site.example.invalid'])('L04 改为原规则允许的值 %s 后可前进及返回，旧错误清除', async (value) => {
    await click(next())
    await typeAddress('not-a-url')
    await focus(next())
    errorText(copy.l04.urlError)
    await typeAddress(value)
    expect(source().getAttribute('aria-invalid')).toBe('false')
    expect(references(source())).toEqual(['onboarding-source-url-hint'])
    expect(host.querySelector('[role=alert]')).toBeNull()
    await click(next())
    expect(host.querySelector('[data-onboarding-step=capture]')).not.toBeNull()
    await previous()
    expect(source().value).toBe(value)
    expect(host.querySelector('[role=alert]')).toBeNull()
  })
})
