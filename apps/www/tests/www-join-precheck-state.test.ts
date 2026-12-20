// @vitest-environment happy-dom
// I7-01 / I7-02 · /join：真实 JoinFunnel 和原格式校验，合成输入；不注册、不验证真实邀请。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import * as validation from '@/components/join-validation'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

const fields = ['company', 'email', 'invite'] as const
type Field = (typeof fields)[number]
const initial = { company: 'AB', email: 'first@example.invalid', invite: 'SAMPLE' }
const edited = { company: 'New Fixture', email: 'second@example.invalid', invite: 'TEST-ONLY' }
const invalid = { company: 'X', email: 'not-an-email', invite: 'SHORT' }
const blocked = vi.fn()
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  blocked.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', blocked)
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(blocked)
  if (typeof navigator.sendBeacon === 'function') vi.spyOn(navigator, 'sendBeacon').mockImplementation(blocked)
  vi.spyOn(validation, 'validateJoinInput')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(blocked).not.toHaveBeenCalled()
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

function input(field: Field) {
  const control = host.querySelector<HTMLInputElement>('#join-' + field)
  if (!control) throw Error('Missing ' + field)
  return control
}
async function change(field: Field, value: string) {
  const control = input(field)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw Error('Missing input setter')
  control.focus()
  await act(async () => {
    setter.call(control, value)
    control.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input(field).value).toBe(value)
  expect(document.activeElement).toBe(input(field))
}
async function submit() {
  const button = host.querySelector<HTMLButtonElement>('button[type=submit]')
  if (!button) throw Error('Missing submit button')
  // document 的冒泡监听在 React 根之后执行；若产品漏掉 preventDefault，也不让测试发出表单。
  let canceled = false
  const guard = (event: Event) => {
    canceled = event.defaultPrevented
    event.preventDefault()
  }
  document.addEventListener('submit', guard)
  try {
    button.focus()
    await act(async () => button.click())
  } finally {
    document.removeEventListener('submit', guard)
  }
  expect(canceled).toBe(true)
}

describe.each(['zh-CN', 'en'] as const)('/join %s', (locale) => {
  const copy = (locale === 'en' ? en : zhCN).join
  beforeEach(async () => {
    await act(async () => root.render(h(StrictMode, null, h(JoinFunnel, { locale, adminUrl: 'https://merchant.example.invalid/' }))))
  })
  function feedback(errors: readonly Field[], passed = false) {
    const statuses = host.querySelectorAll('[role=status]')
    expect(statuses).toHaveLength(passed ? 1 : 0)
    if (passed) expect(statuses[0]?.textContent).toBe(copy.precheckReady)
    else expect(host.textContent).not.toContain(copy.precheckReady)
    for (const field of fields) {
      const control = input(field)
      const bad = errors.includes(field)
      const hint = control.id + '-hint'
      const error = control.id + '-error'
      expect(control.getAttribute('aria-invalid'), field).toBe(String(bad))
      expect(control.getAttribute('aria-describedby')?.split(/\s+/)).toEqual(bad ? [hint, error] : [hint])
      expect(host.querySelector('#' + hint)?.textContent).toBe(copy[`${field}Hint`])
      const alert = host.querySelector('#' + error)
      if (bad) {
        expect(alert?.getAttribute('role')).toBe('alert')
        expect(alert?.textContent).toBe(copy[`${field}Error`])
      } else expect(alert).toBeNull()
    }
    expect(host.querySelectorAll('[role=alert]')).toHaveLength(errors.length)
  }

  it('初始无错误，输入不预检；显式提交才标出错误，保留登录链接', async () => {
    feedback([])
    expect(host.querySelector('a[href="https://merchant.example.invalid/login"]')?.textContent).toBe(copy.signInButton)
    expect(host.querySelector('a[href="/"]')?.textContent).toBe(copy.backHome)
    for (const field of fields) await change(field, invalid[field])
    feedback([])
    expect(validation.validateJoinInput).not.toHaveBeenCalled()
    await submit()
    feedback(fields)
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(1)
  })
  it.each(fields)('通过后编辑 %s：即使格式仍有效也立即撤销通过，恢复原值不自动通过', async (field) => {
    for (const key of fields) await change(key, initial[key])
    await submit()
    feedback([], true)
    await change(field, edited[field])
    feedback([])
    await change(field, initial[field])
    feedback([])
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(1)
    await submit()
    feedback([], true)
    await change(field, invalid[field])
    feedback([])
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(2)
    await submit()
    feedback([field])
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(3)
  })
  it.each(fields)('三项错误后编辑 %s：仍不合格也先撤该项，其他提示保留，显式再检才恢复错误', async (field) => {
    // 所有者 2026-12-18 授权：邀请码/推荐码改为选填，留空合法；先填入格式错误的码以保留三项错误场景
    await change('invite', 'ab')
    await submit()
    feedback(fields)
    await change(field, invalid[field])
    feedback(fields.filter((key) => key !== field))
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(1)
    await submit()
    feedback(fields)
    await change(field, edited[field])
    feedback(fields.filter((key) => key !== field))
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(2)
    for (const key of fields) if (key !== field) expect(input(key).value).toBe(key === 'invite' ? 'ab' : '')
  })
  it('逐个改正旧错，最后一项消失仍不是成功；显式核验使用当前三个值', async () => {
    // 所有者 2026-12-18 授权：邀请码/推荐码改为选填，留空合法；先填入格式错误的码以保留三项错误场景
    await change('invite', 'ab')
    await submit()
    feedback(fields)
    for (const [index, field] of fields.entries()) {
      await change(field, edited[field])
      feedback(fields.slice(index + 1))
    }
    expect(validation.validateJoinInput).toHaveBeenCalledTimes(1)
    await submit()
    feedback([], true)
    expect(validation.validateJoinInput).toHaveBeenLastCalledWith({ company: edited.company, email: edited.email, inviteCode: edited.invite })
  })
})
