// @vitest-environment happy-dom
// FRZ09-UI-SMS-ERROR 独立验收测试（Figma 2:4 · 237:53709 / 237:53749 / 2243:19458）。
// 覆盖：短信验证码无效或过期时留在同一短信验证流程、保留原手机号上下文、仅在显式选择备用邮箱时切换渠道、
// 既有余额不足回退邮箱、不发送真实验证码、不授权登录、沿用既有按钮按压样式与中英文成对文案。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginForm } from '@/app/login/login-form'

const actions = vi.hoisted(() => ({
  requestCode: vi.fn(async () => ({ step: 'code', email: 'owner@example.test' })),
  verifyCode: vi.fn(async () => ({ step: 'code' })),
  signOut: vi.fn(async () => undefined),
}))

let currentLocale = 'zh-CN'
vi.mock('@/app/login/actions', () => actions)
vi.mock('next-intl', () => ({
  useLocale: () => currentLocale,
  useTranslations: () => (key: string) => key,
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  currentLocale = 'zh-CN'
  vi.clearAllMocks()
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

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function get<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function enterSmsCodeStep(dialCode = '+60', phone = '12 345 6789') {
  await mount(h(LoginForm, { available: true }))
  const openSms = get<HTMLButtonElement>('button[data-sms-action="open-sms"]')
  expect(openSms.type).toBe('button')
  await act(async () => openSms.click())

  expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
  expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('phone')

  const dial = get<HTMLSelectElement>('select[name="dialCode"]')
  const phoneInput = get<HTMLInputElement>('input[name="phone"]')
  expect(phoneInput.type).toBe('tel')

  await act(async () => {
    setInputValue(dial, dialCode)
    setInputValue(phoneInput, phone)
  })
  await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

  expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
  expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('code')
}

describe('FRZ09-UI-SMS-ERROR · 手机短信验证码失效留在同一验证流程', () => {
  it('默认保持邮箱登录入口；可用性关闭时直接提示不可用且不渲染短信流程', async () => {
    await mount(h(LoginForm, { available: false }))
    expect(container.querySelector('input[name="email"]')).toBeNull()
    expect(container.querySelector('button[data-sms-action="open-sms"]')).toBeNull()

    await mount(h(LoginForm, { available: true }))
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
    expect(get<HTMLButtonElement>('button[type="submit"]').className).toContain('ui-press-primary')
  })

  it('短信验证码输入页遵循单输入框 OTP 语义（type=text、inputMode=numeric、one-time-code）且提示位于输入框上方', async () => {
    await enterSmsCodeStep('+86', '138 0000 0000')
    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    expect(codeInput.type).toBe('text')
    expect(codeInput.getAttribute('inputmode')).toBe('numeric')
    expect(codeInput.getAttribute('autocomplete')).toBe('one-time-code')
    expect(codeInput.getAttribute('maxlength')).toBe('6')
    expect(document.activeElement).toBe(codeInput)

    const hint = get<HTMLElement>('#sms-code-hint')
    expect(hint.compareDocumentPosition(codeInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()
  })

  it('点击“验证码错误或过期”或提交失效验证码时留在短信错误态并保留原手机号，不跳转邮箱也不授权登录', async () => {
    await enterSmsCodeStep('+60', '12 345 6789')

    await act(async () => get<HTMLButtonElement>('button[data-sms-action="sms-code-error"]').click())

    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('error')
    expect(container.querySelector('input[name="email"]')).toBeNull()

    const alert = get<HTMLElement>('[role="alert"]')
    expect(alert.textContent).toContain('短信验证码无效或已过期')
    const statusCard = get<HTMLElement>('[data-sms-context-card]')
    expect(statusCard.textContent).toContain('验证方式')
    expect(statusCard.textContent).toContain('短信')
    expect(statusCard.textContent).toContain('+60 12 345 6789')

    const retryBtn = get<HTMLButtonElement>('button[data-sms-action="retry-sms"]')
    const fallbackBtn = get<HTMLButtonElement>('button[data-sms-action="fallback-email"]')
    expect(retryBtn.className).toContain('ui-interactive')
    expect(retryBtn.className).toContain('ui-press-primary')
    expect(fallbackBtn.className).toContain('ui-interactive')
    expect(fallbackBtn.className).toContain('ui-press-outline')

    // 返回短信验证后保留原手机号，不要求重新填手机号；再次提交 6 位失效码仍回到同一短信错误态
    await act(async () => retryBtn.click())
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('code')
    expect(container.textContent).toContain('+60 12 345 6789')

    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    expect(document.activeElement).toBe(codeInput)
    await act(async () => setInputValue(codeInput, '000000'))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('error')
    expect(get<HTMLElement>('[data-sms-context-card]').textContent).toContain('+60 12 345 6789')
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()
  })

  it('只有在短信错误态主动点“改用邮箱验证码”才切换回邮箱渠道', async () => {
    await enterSmsCodeStep('+86', '138 0000 0000')
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="sms-code-error"]').click())
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('error')

    await act(async () => get<HTMLButtonElement>('button[data-sms-action="fallback-email"]').click())
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()
  })

  it('既有“余额不足”回退仍回到邮箱登录并显示温和说明', async () => {
    await mount(h(LoginForm, { available: true }))
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="open-sms"]').click())
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('phone')

    await act(async () => get<HTMLButtonElement>('button[data-sms-action="insufficient-balance"]').click())
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
    expect(get<HTMLElement>('[role="status"]').textContent).toContain('邮箱')
  })

  it('英文界面与中英文文案文件键集合完全成对，且英文无中文残留', async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../src/app/login/messages')
    const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, string>
    const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, string>
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    currentLocale = 'en'
    await enterSmsCodeStep('+1', '415 555 0100')
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="sms-code-error"]').click())
    expect(get<HTMLElement>('[role="alert"]').textContent).toMatch(/SMS/i)
    expect(get<HTMLElement>('[data-sms-context-card]').textContent).toContain('+1 415 555 0100')
  })
})
