// @vitest-environment happy-dom
// ADM-FACTS-COPY-2FA-UI 独立验收测试：
// P1-1：/facts 去除「演示」文案，改用诚实、中性的工程文案（中英双语一致）。
// P1-2：/settings 安全（两步验证）补齐 TOTP 开启引导、6 位数字验证码表单校验与恢复码说明抽屉，
//       遵循 MWG (dialog / sms-otp-form / accessible-error-announcement) 与 Tokens v2，
//       后端服务未接入时严禁伪造「已开启」状态或假恢复码。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const network = vi.fn<typeof fetch>()
const session = { tenantId: 'fixture-2fa-tenant', userId: 'fixture-2fa-user' }
const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')

let host: HTMLDivElement
let root: Root

function setViewport(width: number, height: number) {
  const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM?.setViewport({ width, height })
}

beforeEach(() => {
  locale = 'zh-CN'
  setViewport(1440, 900)
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
    if (url.includes('/api/changelog')) return Response.json({ locale, items: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', network)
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

async function renderShellPage(
  pagePromise: Promise<ReactElement<Parameters<typeof AppShell>[0]>>,
  expectedCurrent: string,
  lang: EnabledAdminLocale = 'zh-CN',
) {
  locale = lang
  const page = await pagePromise
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(expectedCurrent)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale: lang, messages: MESSAGES[lang], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw new Error('Missing main#main landmark')
  return main
}

function findButton(container: ParentNode, pattern: RegExp): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((btn) => pattern.test(btn.textContent?.trim() ?? ''))
  if (!match) throw new Error(`Missing button matching ${pattern}`)
  return match
}

async function clickButton(container: ParentNode, pattern: RegExp) {
  const btn = findButton(container, pattern)
  await act(async () => {
    btn.click()
  })
  return btn
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

describe('P1-1: /facts 去除「演示」文案并保持中英一致', () => {
  it('catalog-data.ts 中英文 facts.dropHint 均不含演示文案且诚实说明待接入状态', () => {
    const zhHint = CATALOG_COPY['zh-CN'].facts.dropHint
    const enHint = CATALOG_COPY.en.facts.dropHint

    expect(zhHint).not.toContain('演示')
    expect(zhHint).toContain('PDF')
    expect(zhHint).toMatch(/待接入|未接入/)
    expect(zhHint).toContain('本地')

    expect(enHint).not.toMatch(/\bdemo\b/i)
    expect(enHint).not.toMatch(/[\u4e00-\u9fff]/)
    expect(enHint).toContain('PDF')
    expect(enHint).toMatch(/pending|not connected/i)
    expect(enHint).toMatch(/local/i)
  })

  it('渲染 FactsDesktopWorkbench（中英文）展示诚实文案且无演示字样', async () => {
    await act(async () => root.render(h(FactsDesktopWorkbench, { locale: 'zh-CN', incotermsTitle: '常用贸易术语' })))
    expect(host.textContent).toContain(CATALOG_COPY['zh-CN'].facts.dropHint)
    expect(host.textContent).not.toContain('当前仅演示')
    expect(host.textContent).not.toContain('演示文件选取')

    await act(async () => root.render(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Trade terms' })))
    expect(host.textContent).toContain(CATALOG_COPY.en.facts.dropHint)
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).not.toMatch(/\bdemo\b/i)
    expect(network).not.toHaveBeenCalled()
  })
})

describe('P1-2: /settings 安全（两步验证）TOTP 与恢复码交互抽屉', () => {
  const sheetSelector = '[data-slot="sheet-content"][role="dialog"]'

  it('中文模式（1440 桌面）：开启引导、6 位数字校验、防伪造状态与恢复码抽屉完整可用', async () => {
    const { default: SettingsPage } = await import('@/app/settings/page')
    const main = await renderShellPage(SettingsPage(), '/settings', 'zh-CN')

    await clickButton(main, /^安全（两步验证）$/)
    expect(main.textContent).toContain('两步验证（TOTP）')
    expect(main.textContent).toContain('未开启')
    expect(main.textContent).not.toContain('已开启')

    // 打开 TOTP 开启抽屉
    await clickButton(main, /开启两步验证/)
    const sheet = document.querySelector<HTMLElement>(sheetSelector)
    expect(sheet).not.toBeNull()
    if (!sheet) throw new Error('Missing 2FA setup sheet')

    // 诚实提示后端 TOTP 服务待接入 + 引导步骤
    expect(sheet.textContent).toMatch(/后端.*TOTP.*待接入|TOTP.*待接入/)
    expect(sheet.querySelector('[data-slot="stepper"]')).not.toBeNull()

    // 遵循 MWG sms-otp-form：单一 input[type="text"][inputmode="numeric"][autocomplete="one-time-code"]
    const form = sheet.querySelector<HTMLFormElement>('form')
    const input = sheet.querySelector<HTMLInputElement>('input[name="totpCode"]')
    expect(form).not.toBeNull()
    expect(input).not.toBeNull()
    if (!form || !input) throw new Error('Missing TOTP verification form')

    expect(input.type).toBe('text')
    expect(input.getAttribute('inputmode')).toBe('numeric')
    expect(input.getAttribute('autocomplete')).toBe('one-time-code')
    expect(input.maxLength).toBe(6)
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(input.labels?.length ?? 0).toBeGreaterThanOrEqual(1)
    const initialDescribedBy = input.getAttribute('aria-describedby') ?? ''
    expect(initialDescribedBy.length).toBeGreaterThan(0)

    // 提交非法验证码（非 6 位数字）触发可访问校验错误
    await setInputValue(input, '12ab')
    await submitForm(form)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const errorDescribedBy = input.getAttribute('aria-describedby') ?? ''
    expect(errorDescribedBy.split(/\s+/).length).toBeGreaterThanOrEqual(2)
    expect(sheet.textContent).toContain('6 位数字')
    expect(main.textContent).toContain('未开启')
    expect(main.textContent).not.toContain('已开启')

    // 提交合法 6 位含前导零验证码：通过格式校验，但诚实提示后端待接入，严禁伪造「已开启」
    await setInputValue(input, '012345')
    await submitForm(form)
    expect(input.getAttribute('aria-invalid')).toBe('false')
    const statusBanner = sheet.querySelector('[role="status"]')
    expect(statusBanner).not.toBeNull()
    expect(statusBanner?.textContent).toMatch(/待接入|尚未接入/)
    expect(statusBanner?.textContent).toContain('未开启')
    expect(main.textContent).toContain('未开启')
    expect(main.textContent).not.toContain('已开启')
    // 除初始 /api/changelog 外不触发任何额外请求
    expect(network).toHaveBeenCalledTimes(1)

    // 关闭抽屉后再重开，表单输入与反馈已重置
    await clickButton(sheet, /关闭抽屉/)
    expect(document.querySelector(sheetSelector)).toBeNull()

    await clickButton(main, /开启两步验证/)
    const reopened = document.querySelector<HTMLElement>(sheetSelector)
    const reopenedInput = reopened?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    expect(reopenedInput?.value).toBe('')
    expect(reopenedInput?.getAttribute('aria-invalid')).toBe('false')
    await clickButton(reopened ?? document, /关闭抽屉/)

    // 打开恢复码说明抽屉
    await clickButton(main, /恢复码/)
    const recoverySheet = document.querySelector<HTMLElement>(sheetSelector)
    expect(recoverySheet).not.toBeNull()
    if (!recoverySheet) throw new Error('Missing recovery codes sheet')
    expect(recoverySheet.textContent).toMatch(/恢复码/)
    expect(recoverySheet.textContent).toMatch(/待接入|尚未接入/)
    expect(recoverySheet.textContent).toMatch(/10/)
    const regenBtn = findButton(recoverySheet, /生成恢复码|重置恢复码/)
    expect(regenBtn.disabled).toBe(true)
    await clickButton(recoverySheet, /关闭抽屉/)
  }, 20_000)

  it('英文模式与 390 手机视口：完整双语且无中文泄漏', async () => {
    setViewport(390, 844)
    const { default: SettingsPage } = await import('@/app/settings/page')
    const main = await renderShellPage(SettingsPage(), '/settings', 'en')

    await clickButton(main, /^Security \(2FA\)$/)
    expect(main.textContent).toContain('Two-Factor Auth (TOTP)')
    expect(main.textContent).toContain('Off')
    expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // TOTP drawer in EN
    await clickButton(main, /Set Up Two-Factor Auth/i)
    const sheet = document.querySelector<HTMLElement>(sheetSelector)
    expect(sheet).not.toBeNull()
    if (!sheet) throw new Error('Missing EN 2FA sheet')
    expect(sheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(sheet.textContent).toMatch(/not connected|pending/i)

    const form = sheet.querySelector<HTMLFormElement>('form')
    const input = sheet.querySelector<HTMLInputElement>('input[name="totpCode"]')
    if (!form || !input) throw new Error('Missing EN TOTP form')

    await setInputValue(input, '123')
    await submitForm(form)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(sheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    await setInputValue(input, '098765')
    await submitForm(form)
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(sheet.querySelector('[role="status"]')?.textContent).toMatch(/not connected|pending/i)
    expect(sheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(main.textContent).toContain('Off')
    await clickButton(sheet, /Close drawer/i)

    // Recovery codes drawer in EN
    await clickButton(main, /Recovery Codes/i)
    const recoverySheet = document.querySelector<HTMLElement>(sheetSelector)
    expect(recoverySheet).not.toBeNull()
    if (!recoverySheet) throw new Error('Missing EN recovery sheet')
    expect(recoverySheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(recoverySheet.textContent).toMatch(/not connected|pending/i)
    expect(findButton(recoverySheet, /Regenerate Recovery Codes/i).disabled).toBe(true)
  }, 20_000)
})

describe('源码静态合规（Tokens v2 / 零硬编码色值）', () => {
  it('修改的目标源码文件不含硬编码 hex/rgb/hsl 色值', () => {
    for (const rel of ['src/components/desktop/catalog-data.ts', 'src/components/desktop/ops-settings-workbench.tsx']) {
      const content = readFileSync(resolve(adminRoot, rel), 'utf8')
      expect(content, `${rel} contains hardcoded hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${rel} contains hardcoded rgb/hsl color`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }
  })
})
