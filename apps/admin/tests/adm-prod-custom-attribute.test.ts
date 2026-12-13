// @vitest-environment happy-dom
// D53 / B6-07：实际 M11、独立页、AppShell 和登录守卫；只模拟会话读取及网络。
// #265 的真实写权限、唯一键、审计由原隔离库验收；这里不向任何服务提交定义或事实。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import MobileProductsPage from '@/app/mobile/products/page'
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

const network = vi.fn<typeof fetch>()

const endpoint = '/api/catalog/custom-attributes'
const list = '/mobile/products'
const create = '/products/custom-attributes/new'
const member = { tenantId: 'fixture-team', userId: 'fixture-member' }
const id = '215e6ac6-7689-4edf-8c61-8dd5509ea9ce'
const success = () => Response.json({ id }, { status: 201 })
const item = { key: 'x_custom_finish', names: { en: 'Surface finish' }, subjectTypes: ['PRODUCT', 'VARIANT'], valueType: 'text', riskLevel: 'MEDIUM' }
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(member)
  network.mockReset().mockRejectedValue(new Error('Unexpected request'))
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
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL(endpoint, location.href).href)
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')

    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('POST')
    expect(new Headers(init?.headers ?? req?.headers).get('content-type')).toMatch(/^application\/json(?:;|$)/i)
  }
})
async function render(path: typeof list | typeof create = create, state?: string) {
  const entry = '../src/app/products/custom-attributes/new/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> =
    path === list ? await MobileProductsPage({ searchParams: Promise.resolve(state ? { state } : {}) }) : await (await import(entry)).default()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path === list ? '/products' : create)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function pending() {
  let finish!: (response: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve
    }),
  )
  return async (response: Response) => act(async () => finish(response))
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}

function field(main: Element, id: string) {
  const control = main.querySelector<HTMLInputElement | HTMLSelectElement>('#' + id)
  if (!control) throw Error('Missing control ' + id)
  const label = Array.from(main.querySelectorAll('label')).find((label) => label.contains(control) || label.htmlFor === id)
  expect(label?.textContent?.trim()).toBeTruthy()
  focus(control)
  return control
}
async function type(main: Element, id: 'key' | 'zh-CN' | 'en' | 'unit', value: string) {
  const input = field(main, id)
  expect(input).toBeInstanceOf(HTMLInputElement)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing native input')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function select(main: Element, id: 'valueType' | 'riskLevel') {
  const menu = field(main, id)
  if (!(menu instanceof HTMLSelectElement)) throw Error('Missing select ' + id)
  return menu
}
async function choose(main: Element, id: 'valueType' | 'riskLevel', value: string) {
  const menu = select(main, id)
  await act(async () => {
    menu.value = value
    menu.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
function subject(main: Element, id: 'PRODUCT' | 'VARIANT') {
  const control = field(main, id)
  if (!(control instanceof HTMLInputElement) || control.type !== 'checkbox') throw Error('Missing checkbox ' + id)
  return control
}
async function toggle(main: Element, id: 'PRODUCT' | 'VARIANT') {
  const box = subject(main, id)
  await act(async () => box.click())
}
function confirmButton(main: Element) {
  return Array.from(main.querySelectorAll('button')).find((button) =>
    (locale === 'en' ? /^confirm creation$/i : /^确认创建$/).test(button.textContent?.trim() ?? ''),
  )
}
async function submit(main: Element) {
  const confirm = confirmButton(main)
  if (!confirm) throw Error('Missing confirmation')
  expect(confirm.disabled).toBe(false)
  focus(confirm)
  expect(network).not.toHaveBeenCalled()
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(network).toHaveBeenCalledTimes(1)
}
async function payload(expected: unknown) {
  const call = network.mock.calls[0]
  if (!call) throw Error('Missing POST')
  const [input, init] = call
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null)
  if (typeof body !== 'string') throw Error('Expected JSON body')
  expect(JSON.parse(body)).toStrictEqual(expected)
}
async function draft() {
  const main = await render()
  await type(main, 'key', item.key)
  await type(main, 'en', item.names.en)
  expect(confirmButton(main)?.disabled).toBe(false)
  return main
}
function safe(main: Element) {
  expect(network).toHaveBeenCalledTimes(1)
  expect(main.innerHTML).not.toContain(id)
  expect(main.innerHTML).not.toMatch(/private-detail|fixture-team|fixture-member/)
  for (const link of main.querySelectorAll('a')) expect([list, '/login']).toContain(link.getAttribute('href'))
  expect(confirmButton(main)?.disabled ?? true).toBe(true)
}
function cleared(main: Element) {
  safe(main)
  for (const el of main.querySelectorAll<HTMLInputElement>('input:not([type=checkbox])')) expect(el.value).toBe('')
  expect(main.textContent).not.toMatch(/Surface finish|x_custom_finish/)
}
it.each([list, create] as const)('%s：未登录先返回登录页，不查询或试写', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', 320, /新建自定义属性|添加自定义属性/, /已创建/],
  ['en', 1440, /(?:new|add) custom attribute/i, /created/i],
] as const)('%s 宽 %i：M11 保留原跳转，独立页无预写，默认双主体中风险，仅明确确认一次', async (lang, width, title, done) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 780 })
  const mobile = await render(list)
  expect(mobile.querySelector('[role=tablist]')).not.toBeNull()
  for (const href of ['/products', '/more']) expect(mobile.querySelector('a[href="' + href + '"]')).not.toBeNull()
  const link = mobile.querySelector<HTMLAnchorElement>('a[href="' + create + '"]')
  if (!link) throw Error('Missing M11 custom attribute entry')
  focus(link)
  expect(link.textContent).toMatch(title)
  const main = await render()
  expect(main.querySelector('h1')?.textContent).toMatch(title)
  const back = main.querySelector<HTMLAnchorElement>('a[href="' + list + '"]')
  if (!back) throw Error('Missing M11 back link')
  focus(back)
  expect(confirmButton(main)?.disabled).toBe(true)
  for (const [name, values] of [
    ['valueType', ['text', 'number']],
    ['riskLevel', ['MEDIUM', 'HIGH']],
  ] as const) {
    const menu = select(main, name)
    expect(menu.value).toBe(values[0])
    expect(Array.from(menu.options, (option) => option.value).sort()).toEqual([...values].sort())
  }
  expect(main.querySelector('#unit')).toBeNull()
  expect(subject(main, 'PRODUCT').checked).toBe(true)
  expect(subject(main, 'VARIANT').checked).toBe(true)
  await type(main, 'en', item.names.en)
  expect(confirmButton(main)?.disabled).toBe(true)
  await type(main, 'key', item.key)
  const finish = pending()
  await submit(main)
  await payload(item)
  expect(main.textContent).not.toMatch(done)
  await finish(success())
  cleared(main)
  expect(main.querySelector('[role=status]')?.textContent).toMatch(done)
})
it('M11 原出错态仍能回空态并返回桌面页，不自动触发创建', async () => {
  const main = await render(list, 'error')
  const retry = main.querySelector<HTMLButtonElement>('[data-action=retry]')
  if (!retry) throw Error('Missing M11 retry')
  await act(async () => retry.click())
  expect(main.querySelector('[data-view-state=empty] a[href="/products"]')).not.toBeNull()
  expect(main.querySelector('a[href="' + create + '"]')).not.toBeNull()
  expect(network).not.toHaveBeenCalled()
})
it('仅变体、双语、数值单位与主动选择的高风险：按 #265 原值和字段提交', async () => {
  const main = await draft()
  await toggle(main, 'PRODUCT')
  await choose(main, 'valueType', 'number')
  await type(main, 'unit', 'kg/m²')
  await type(main, 'zh-CN', '样本重量')
  await type(main, 'en', 'Sample Weight')
  await choose(main, 'riskLevel', 'HIGH')
  network.mockResolvedValueOnce(success())
  await submit(main)
  await payload({
    key: item.key,
    names: { 'zh-CN': '样本重量', en: 'Sample Weight' },
    unit: 'kg/m²',
    valueType: 'number',
    subjectTypes: ['VARIANT'],
    riskLevel: 'HIGH',
  })
  cleared(main)
})
it('仅产品、中文名：清空双主体禁提交；数值切回文本不残留单位或补英文翻译', async () => {
  const main = await render()
  await type(main, 'key', 'x_0')
  await type(main, 'zh-CN', '自定义纹理')
  await choose(main, 'valueType', 'number')
  await type(main, 'unit', 'cm')
  await choose(main, 'valueType', 'text')
  expect(main.querySelector('#unit')).toBeNull()
  await toggle(main, 'VARIANT')
  await toggle(main, 'PRODUCT')
  expect(confirmButton(main)?.disabled).toBe(true)
  await toggle(main, 'PRODUCT')
  network.mockResolvedValueOnce(success())
  await submit(main)
  await payload({ ...item, key: 'x_0', names: { 'zh-CN': '自定义纹理' }, subjectTypes: ['PRODUCT'] })
  cleared(main)
})
it('数值单位可缺省，已填写后切换再回来不暗中复用；键名允许 61 个后缀字符', async () => {
  const main = await draft()
  const key = 'x_' + 'a'.repeat(61)
  await type(main, 'key', key)
  await choose(main, 'valueType', 'number')
  await type(main, 'unit', 'cm')
  await choose(main, 'valueType', 'text')
  await choose(main, 'valueType', 'number')
  expect(field(main, 'unit').value).toBe('')
  network.mockResolvedValueOnce(success())
  await submit(main)
  await payload({ ...item, key, valueType: 'number' })
})

it('与 #265 一致：不修复非法键，不忽略无效的第二名称或单位，长度以 UTF-16 计', async () => {
  const main = await render()
  await type(main, 'key', item.key)
  expect(confirmButton(main)?.disabled).toBe(true)
  await type(main, 'zh-CN', '有名称')
  for (const bad of ['x_', 'key', 'x_大', 'x_Bad', 'x_a-b', 'x_' + 'a'.repeat(62)]) {
    await type(main, 'key', bad)
    expect(confirmButton(main)?.disabled).toBe(true)
  }
  await type(main, 'key', item.key)
  await choose(main, 'valueType', 'number')
  const names = { en: '🌐'.repeat(100), 'zh-CN': '有名称' }
  const unit = 'u'.repeat(32)
  for (const [field, valid] of [
    ['en', names.en],
    ['unit', unit],
  ] as const) {
    for (const bad of ['   ', '<plain>', 'a\u0007b', 'override\u202e', '\u2066isolate', 'a\ud800', valid + 'x']) {
      await type(main, field, bad)
      expect(confirmButton(main)?.disabled).toBe(true)
    }
    await type(main, field, valid)
    expect(confirmButton(main)?.disabled).toBe(false)
  }
  network.mockResolvedValueOnce(success())
  await submit(main)
  await payload({ ...item, valueType: 'number', names, unit })
})
it.each([
  [400, 'invalid_input', /已拒绝|无效/],
  [409, 'conflict', /属性键已存在|属性键.*已被使用/],
  [401, 'unauthenticated', /登录/],
  [403, 'forbidden', /权限|无权/],
] as const)('%i 明确失败，不当作已创建，不重复提交或展示服务端细节', async (status, code, reason) => {
  const main = await draft()
  network.mockResolvedValueOnce(Response.json({ code, detail: 'private-detail' }, { status }))
  await submit(main)
  if (status === 401 || status === 403) cleared(main)
  else safe(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(reason)
  expect(main.textContent).not.toContain('已创建')
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
})
it.each([
  ['传输中断', null, null],
  ['服务不可用', 503, { code: 'external_unavailable' }],
  ['非 201', 200, { id }],
  ['缺失 id', 201, {}],
  ['非 UUID', 201, { id: 'private-detail' }],
  ['额外字段', 201, { id, detail: 'private-detail' }],
  ['无法解析', 201, null],
] as const)('%s：不能确认创建，提示先核实，无回显、自动重放或一键重试', async (_, status, body) => {
  locale = 'en'
  const main = await draft()
  if (status === null) network.mockRejectedValueOnce(new Error('private-detail'))
  else network.mockResolvedValueOnce(body === null ? new Response('private-detail', { status }) : Response.json(body, { status }))
  await submit(main)
  cleared(main)
  const message = main.querySelector('[role=alert]')?.textContent
  expect(message).toMatch(/unable to confirm|cannot confirm|unknown/i)
  expect(message).toMatch(/check|verify/i)
  expect(main.querySelector('[role=status]')?.textContent ?? '').not.toMatch(/created/i)
  expect(main.textContent).not.toMatch(/retry|try again/i)
})
it('同一路由新会话不继承旧草稿或迟到回执', async () => {
  const main = await draft()
  const finish = pending()
  await submit(main)
  readSession.mockResolvedValueOnce({ ...member, tenantId: 'fixture-team-b' })
  const next = await render()
  cleared(next)
  await type(next, 'key', 'x_unrelated')
  await finish(success())
  expect(network).toHaveBeenCalledTimes(1)
  expect(field(next, 'key').value).toBe('x_unrelated')
  expect(next.textContent).not.toContain('已创建')
  expect(next.innerHTML).not.toContain(id)
})
