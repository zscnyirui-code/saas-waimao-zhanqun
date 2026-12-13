// @vitest-environment happy-dom
// FRZ09-UI-SMS-ERROR 独立验收测试（含 P0-1 清除原型演示按钮 + 行内错误提示 + 顶栏副标题一致化）。
// 覆盖：短信手机号页与验证码页绝不常驻原型状态跳转按钮、副标题随邮箱/短信渠道一致切换、
// 验证码页初始 aria-invalid="false" 且无 role="alert"、提交后就地展示行内 role="alert" + aria-invalid="true"
// 且焦点保留在输入框、保留原手机号上下文、不跳转邮箱、不授权登录，仅主动点击「换邮箱」才切回邮箱登录。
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
  expect(container.querySelector('button[data-sms-action="insufficient-balance"]')).toBeNull()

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

describe('FRZ09-UI-SMS-ERROR · 手机短信验证码事件驱动行内错误反馈与渠道一致副标题', () => {
  it('默认保持邮箱登录入口并渲染邮箱副标题；可用性关闭时直接提示不可用且不渲染短信流程', async () => {
    await mount(h(LoginForm, { available: false }))
    expect(container.querySelector('input[name="email"]')).toBeNull()
    expect(container.querySelector('button[data-sms-action="open-sms"]')).toBeNull()

    await mount(h(LoginForm, { available: true }))
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLElement>('[data-login-subtitle]').textContent).toBe('subtitle')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
    expect(get<HTMLButtonElement>('button[type="submit"]').className).toContain('ui-press-primary')

    // page.tsx 不再在表单外部硬编码邮箱副标题
    const pageSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/app/login/page.tsx'), 'utf8')
    expect(pageSrc).not.toContain("t('auth.subtitle')")
  })

  it('短信手机号页不存在原型“余额不足”按钮，且顶栏副标题切换为短信文案', async () => {
    await mount(h(LoginForm, { available: true }))
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="open-sms"]').click())

    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('phone')
    expect(container.querySelector('button[data-sms-action="insufficient-balance"]')).toBeNull()
    expect(get<HTMLElement>('[data-login-subtitle]').textContent).not.toBe('subtitle')
    expect(get<HTMLElement>('[data-login-subtitle]').textContent).toContain('短信')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(get<HTMLInputElement>('input[name="phone"]').getAttribute('aria-invalid')).toBe('false')
  })

  it('短信验证码页不存在原型错误跳转按钮，遵循单输入框 OTP 语义且初始 aria-invalid="false"、无 role="alert"', async () => {
    await enterSmsCodeStep('+86', '138 0000 0000')
    expect(container.querySelector('button[data-sms-action="sms-code-error"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')).toBeNull()

    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    expect(codeInput.type).toBe('text')
    expect(codeInput.getAttribute('inputmode')).toBe('numeric')
    expect(codeInput.getAttribute('autocomplete')).toBe('one-time-code')
    expect(codeInput.getAttribute('maxlength')).toBe('6')
    expect(codeInput.getAttribute('aria-invalid')).toBe('false')
    expect(codeInput.getAttribute('aria-describedby')).toBe('sms-code-hint')
    expect(document.activeElement).toBe(codeInput)

    const hint = get<HTMLElement>('#sms-code-hint')
    expect(hint.compareDocumentPosition(codeInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()
  })

  it('点击“验证并继续”提交后留在短信验证码页，行内 role="alert" + aria-invalid="true"、焦点保留在输入框、保留原手机号且不跳转邮箱也不授权登录', async () => {
    await enterSmsCodeStep('+60', '12 345 6789')
    expect(container.querySelector('button[data-sms-action="sms-code-error"]')).toBeNull()

    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    const submitBtn = get<HTMLButtonElement>('button[type="submit"]')
    const fallbackBtn = get<HTMLButtonElement>('button[data-sms-action="fallback-email"]')
    expect(submitBtn.className).toContain('ui-interactive')
    expect(submitBtn.className).toContain('ui-press-primary')
    expect(fallbackBtn.className).toContain('ui-interactive')
    expect(fallbackBtn.className).toContain('ui-press-outline')

    await act(async () => setInputValue(codeInput, '000000'))
    await act(async () => submitBtn.click())

    // 留在短信验证码页，不跳转邮箱
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('sms')
    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('code')
    expect(container.querySelector('input[name="email"]')).toBeNull()

    // 行内 role="alert" + aria-invalid="true" + 焦点保留在输入框
    expect(codeInput.getAttribute('aria-invalid')).toBe('true')
    expect(codeInput.getAttribute('aria-describedby')).toBe('sms-code-hint sms-code-error')
    expect(document.activeElement).toBe(codeInput)

    const alert = get<HTMLElement>('#sms-code-error[role="alert"]')
    expect(codeInput.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(alert.textContent).toContain('短信验证码无效或已过期')

    // 保留原手机号上下文卡片
    const statusCard = get<HTMLElement>('[data-sms-context-card]')
    expect(statusCard.textContent).toContain('验证方式')
    expect(statusCard.textContent).toContain('短信')
    expect(statusCard.textContent).toContain('+60 12 345 6789')

    // 绝不调用邮箱发码或核验登录动作
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()

    // 重新输入时清除行内错误提示（validate-input-after-interaction 优雅恢复）
    await act(async () => setInputValue(codeInput, '123456'))
    expect(codeInput.getAttribute('aria-invalid')).toBe('false')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('只有在主动点击“换邮箱”时才切回邮箱登录', async () => {
    await enterSmsCodeStep('+86', '138 0000 0000')
    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    await act(async () => setInputValue(codeInput, '111111'))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())
    expect(get<HTMLElement>('[role="alert"]')).toBeTruthy()

    await act(async () => get<HTMLButtonElement>('button[data-sms-action="fallback-email"]').click())
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLElement>('[data-login-subtitle]').textContent).toBe('subtitle')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
    expect(actions.requestCode).not.toHaveBeenCalled()
    expect(actions.verifyCode).not.toHaveBeenCalled()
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
    expect(container.querySelector('button[data-sms-action="sms-code-error"]')).toBeNull()
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const codeInput = get<HTMLInputElement>('input[name="smsCode"]')
    await act(async () => setInputValue(codeInput, '000000'))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())
    expect(codeInput.getAttribute('aria-invalid')).toBe('true')
    expect(get<HTMLElement>('[role="alert"]').textContent).toMatch(/SMS/i)
    expect(get<HTMLElement>('[data-sms-context-card]').textContent).toContain('+1 415 555 0100')
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
