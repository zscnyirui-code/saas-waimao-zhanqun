// @vitest-environment happy-dom
// A5-19 / D30：实际页面未提供历史或开票金额。仅本地切换界面与说明抽屉，不发起业务请求。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WalletPage from '@/app/wallet/page'
import { AppShell } from '@/components/app-shell'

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

const network = vi.fn()

let root: Root
let host: HTMLDivElement
const dialog = '[role="dialog"][data-slot="sheet-content"]'
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue({ tenantId: 'fixture-team', userId: 'fixture-user' })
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
async function render(lang: EnabledAdminLocale) {
  locale = lang
  const page = await WalletPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/wallet')
  expect(readSession).toHaveBeenCalled()
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing wallet')
  return main
}
function button(scope: Element, label: RegExp) {
  const found = Array.from(scope.querySelectorAll('button')).find((btn) => label.test(btn.textContent?.trim() ?? ''))
  if (!found) throw Error('Missing button: ' + label)
  expect(found.disabled).toBe(false)
  return found
}
async function billing(lang: EnabledAdminLocale) {
  const main = await render(lang)
  const tab = button(main, lang === 'en' ? /^Billing & Invoices$/ : /^账单与发票$/)
  await act(async () => tab.click())
  expect(tab.getAttribute('data-state')).toBe('on')
  return main
}
function infoButton(main: Element) {
  const matches = Array.from(main.querySelectorAll<HTMLButtonElement>('button[data-slot="button"]')).filter((btn) =>
    /开票|发票|invoic/i.test(btn.textContent ?? ''),
  )
  expect(matches).toHaveLength(1)
  const found = matches[0]
  if (!found) throw Error('Missing invoice entry')
  return found
}
async function show(btn: HTMLButtonElement) {
  expect(btn.type).toBe('button')
  expect(btn.disabled).toBe(false)
  expect(btn.tabIndex).toBeGreaterThanOrEqual(0)
  await act(async () => btn.focus())
  expect(document.activeElement === btn).toBe(true)
  await act(async () => btn.click())
  const panel = document.querySelector<HTMLElement>(dialog)
  if (!panel) throw Error('Missing Sheet')
  expect(panel.contains(document.activeElement)).toBe(true)
  return panel
}
async function dismissByEscape() {
  const active = document.activeElement
  if (!active?.closest(dialog)) throw Error('Focus is not in Sheet')
  await act(async () => {
    active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector(dialog)).toBeNull()
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}
const noAmount = /[¥￥$€£]\s*\d|\b(?:CNY|USD|MYR)\s*\d|\d+\.\d{2}|余额为零|可开票金额为零|zero (?:balance|invoiceable amount)/i
const noRecords = /暂无.{0,5}(?:账单|发票|记录)|没有.{0,5}(?:账单|发票|记录)|no (?:billing )?(?:statements|invoices|records)|0 张/i
const noInteraction = 'input, select, textarea, form, a[href], [download], button[type="submit"]'
for (const lang of ['zh-CN', 'en'] as const) {
  const en = lang === 'en'
  const unknown = en ? /not (?:been )?(?:loaded|retrieved|connected)|unavailable|not yet (?:been )?loaded/i : /未读取|未接入|未加载|尚未查询|暂时无法读取/
  const explanation = en ? /invoic(?:e|ing) (?:information|details|guide|help)|about invoic/i : /(?:开票|发票)(?:说明|须知|指引)/
  it(lang + '：保留 D17 入口、D30 三张计费原则卡、排序和 30 天通知', async () => {
    const main = await billing(lang)
    for (const value of en ? ['Free to Use', 'Pay as You Go', 'Pass-Through', '30 days'] : ['免费使用', '按实耗结算', '按次列支', '30 天'])
      expect(main.textContent).toContain(value)
    const headers = main.querySelectorAll('th[data-slot="sortable-header"]')
    expect(headers).toHaveLength(5)
    const header = headers[0]
    if (!header) throw Error('Missing date header')
    await act(async () => header.querySelector('button')?.click())
    expect(header.getAttribute('aria-sort')).toBe('ascending')
    await act(async () => button(main, en ? /^Pricing Details$/ : /^查看计费明细$/).click())
    expect(main.textContent).toContain(en ? 'Invoices This Month' : '本月发票')
    expect(main.textContent).toContain('¥ 0.00')
  })
  it(lang + '：历史未读取，不能称没有记录或给出虚构金额及链接', async () => {
    const main = await billing(lang)
    const table = main.querySelector('table tbody')
    if (!table) throw Error('Missing billing history')
    expect(table.querySelectorAll('tr')).toHaveLength(1)
    expect(table.textContent).not.toMatch(noRecords)
    expect(table.textContent).toMatch(unknown)
    expect(table.textContent).not.toMatch(noAmount)
    expect(table.querySelector(noInteraction + ',button')).toBeNull()
  })
  it(lang + '：入口和标题明确为说明，不是开票申请按钮', async () => {
    const entry = infoButton(await billing(lang))
    const panel = await show(entry)
    const title = panel.querySelector('[data-slot="sheet-title"]')?.textContent
    for (const text of [entry.textContent, title]) {
      expect(text).toMatch(explanation)
      expect(text).not.toMatch(/申请|下载|request|download/i)
    }
  })
  it(lang + '：说明抽屉不报开票资格、可开票金额、余额或消费，只提供关闭', async () => {
    const panel = await show(infoButton(await billing(lang)))
    expect(panel.textContent).not.toMatch(noAmount)
    expect(panel.textContent).not.toMatch(noRecords)
    expect(panel.textContent).not.toMatch(
      /当前钱包余额|本月累计消耗|当前可开票金额为|已具备开票资格|不符合开票|current balance|month-to-date spend|invoiceable balance is|you (?:are|aren’t|are not) eligible/i,
    )
    expect(panel.querySelector('[data-slot="sheet-description"]')?.textContent).toMatch(unknown)
    expect(panel.querySelector(noInteraction)).toBeNull()
    expect(panel.querySelectorAll('button')).toHaveLength(1)
    if (en) expect(panel.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
  it(lang + '：说明面板可用 Esc 或现有关闭键退出，留在账单页', async () => {
    const main = await billing(lang)
    const entry = infoButton(main)
    await show(entry)
    await dismissByEscape()
    const close = button(await show(entry), en ? /^Close drawer$/i : /^关闭抽屉$/)
    await act(async () => close.click())
    expect(document.querySelector(dialog)).toBeNull()
    expect(main.querySelector('[data-slot="breadcrumb"]')).not.toBeNull()
  })
  it(lang + '：原概览、预算说明和用量说明独立，不误用发票说明', async () => {
    const main = await render(lang)
    expect(button(main, en ? /^Top Up$/ : /^充值$/).type).toBe('button')
    for (const [opener, label] of [
      [en ? /^Set Budget Cap$/ : /^设置预算上限$/, en ? 'Monthly Budget Cap' : '设置月度预算上限'],
      [en ? /^Usage Details$/ : /^用量明细$/, en ? 'Monthly Usage Details' : '本月用量明细'],
    ] as const) {
      const panel = await show(button(main, opener))
      expect(panel.querySelector('[data-slot="sheet-title"]')?.textContent).toBe(label)
      expect(panel.textContent).toContain(en ? 'Current Balance' : '当前钱包余额')
      expect(panel.textContent).toContain(en ? 'Month-to-Date Spend' : '本月累计消耗')
      await dismissByEscape()
    }
  })
}
