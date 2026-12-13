// @vitest-environment happy-dom
// D4-06 R2：经客户页进入导入页，走真实登录守卫、AppShell 和 #429 控件。
// 会话与文件均为合成数据；所有 fetch 在本进程截断。#268 的真实权限、去重与审计另见 d4-buyer-contact-csv-import。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CustomersPage from '@/app/customers/page'
import { AppShell } from '@/components/app-shell'
import { parseBuyerContactImport } from '@/server/buyer-contact-csv'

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
const dataSource = 'Fixture-source-731'
const csv = '\uFEFFname,email\r\n"Fixture, ""灯""",demo731@example.test\r\nSecond,second@example.test\r\nLater,demo731@example.test\r\n'
const leak = /fixture-source-731|fixture-list-731|demo731|second@example|merchant-731|member-731|private-detail-731/i
const file = (body: BlobPart = csv) => new File([body], 'fixture-list-731.csv', { type: 'text/csv' })
const result = { imported: 2, skipped: 1 }
const unknown = /先核实|核实.*再|check.*before|check.*first|verify.*before/i
const log = vi.fn()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 320, height: 720 })
  readSession.mockReset().mockResolvedValue({ tenantId: 'merchant-731', userId: 'member-731' })
  network.mockReset().mockRejectedValue(new Error('unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  log.mockClear()
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation(log)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(location.href).not.toMatch(leak)
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
  for (const args of log.mock.calls)
    for (const value of args) {
      expect(String(value)).not.toMatch(leak)
      if (value && typeof value === 'object') expect(Object.values(value).map(String).join(' ')).not.toMatch(leak)
    }
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    const url = new URL(req?.url ?? String(input), location.href)
    expect(url.href).toBe(new URL('/api/crm/contacts/import', location.href).href)
    expect((init?.method ?? req?.method)?.toUpperCase()).toBe('POST')
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    const headers = new Headers(init?.headers ?? req?.headers)
    expect(headers.get('content-type')).toMatch(/^application\/json(?:;|$)/i)
    expect(Array.from(headers.values()).join(' ')).not.toMatch(leak)
  }
})

async function render(path: '/customers' | '/customers/import' = '/customers/import', lang: EnabledAdminLocale = 'zh-CN') {
  locale = lang
  const entry = '../src/app/customers/import/page.tsx'
  const element: ReactElement<Parameters<typeof AppShell>[0]> =
    path === '/customers' ? await CustomersPage({ searchParams: Promise.resolve({}) }) : await (await import(entry)).default()
  expect(element.type).toBe(AppShell)
  expect(element.props.current).toBe(path)
  const children = await AppShell(element.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function controls(main: Element) {
  const picker = main.querySelector<HTMLInputElement>('[data-slot=upload-dropzone] input[type=file]')
  const source = main.querySelector<HTMLTextAreaElement>('textarea[data-slot=textarea]')
  const confirm = main.querySelector<HTMLButtonElement>('button[data-slot=button]')
  if (!picker || !source || !confirm) throw Error('Missing CSV, source or confirm control')
  return { picker, source, confirm }
}
function focus(el: HTMLElement) {
  expect(el.tabIndex).toBeGreaterThanOrEqual(0)
  el.focus()
  expect(document.activeElement).toBe(el)
}
async function choose(main: Element, selected = file()) {
  const { picker } = controls(main)
  focus(picker)
  await act(async () => {
    picker.files = Object.assign(new FileList(), [selected])
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function type(main: Element, value: string) {
  const { source } = controls(main)
  focus(source)
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!set) throw Error('Missing native textarea setter')
  await act(async () => {
    set.call(source, value)
    source.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function prepare(main: Element, selected = file(), origin = dataSource) {
  await choose(main, selected)
  await type(main, origin)
  expect(network).not.toHaveBeenCalled()
  expect(controls(main).confirm.disabled).toBe(false)
}
async function submit(main: Element, twice = false) {
  const { confirm } = controls(main)
  focus(confirm)
  await act(async () => {
    confirm.click()
    if (twice) confirm.click()
  })
}
async function posted(wantCsv = csv, wantSource = dataSource) {
  expect(network).toHaveBeenCalledTimes(1)
  const first = network.mock.calls[0]
  if (!first) throw Error('No import request')
  const [input, init] = first
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null)
  if (typeof body !== 'string') throw Error('Expected JSON text')
  expect(JSON.parse(body)).toEqual({ csv: wantCsv, dataSource: wantSource })
  expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(65536)
}
function feedback(main: Element) {
  const messages = Array.from(main.querySelectorAll('[role=status],[role=alert],[aria-live]'), (el) => el.textContent).join(' ')
  expect(messages).not.toMatch(leak)
  for (const link of main.querySelectorAll('a')) expect(link.href).not.toMatch(leak)
  return messages
}
function cleared(main: Element) {
  expect(main.innerHTML).not.toMatch(leak)
  expect(main.querySelector<HTMLInputElement>('input[type=file]')?.files?.length ?? 0).toBe(0)
  expect(main.querySelector('textarea')?.value ?? '').toBe('')
  expect(main.querySelector<HTMLButtonElement>('button[data-slot=button]')?.disabled ?? true).toBe(true)
}
function pending() {
  let resolve!: (value: Response) => void
  network.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done
    }),
  )
  return async () => act(async () => resolve(Response.json(result)))
}

it.each(['/customers', '/customers/import'] as const)('%s：未登录时重定向，不发送任何数据', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  expect(network).not.toHaveBeenCalled()
})
it.each([
  ['zh-CN', /导入联系人/, /数据来源/, /确认导入/, /已导入\s*2.*跳过\s*1/],
  ['en', /Import contacts/i, /Data source/i, /Confirm import/i, /Imported\s*2.*skipped\s*1/i],
] as const)('%s：客户页进入，原生可聚焦控件，明确确认前零请求；双击只提交一次，完毕只报计数', async (lang, title, label, action, counts) => {
  const list = await render('/customers', lang)
  const link = list.querySelector<HTMLAnchorElement>('a[href="/customers/import"]')
  if (!link) throw Error('Missing contact import link')
  expect(link.textContent).toMatch(title)
  focus(link)
  expect(network).not.toHaveBeenCalled()
  const finish = pending()
  const main = await render('/customers/import', lang)
  expect(main.textContent).toMatch(title)
  expect(main.querySelector('a[href="/customers"]')).not.toBeNull()
  const { picker, source, confirm } = controls(main)
  expect(picker.multiple).toBe(false)
  expect(picker.accept).toMatch(/csv/i)
  expect(picker.getAttribute('aria-label')).toMatch(/CSV/i)
  expect(Array.from(main.querySelectorAll('label')).find((el) => el.htmlFor === source.id)?.textContent).toMatch(label)
  expect(confirm.textContent).toMatch(action)
  expect(confirm.disabled).toBe(true)
  await choose(main)
  expect(controls(main).confirm.disabled).toBe(true)
  await type(main, '  ' + dataSource + '  ')
  expect(network).not.toHaveBeenCalled()
  expect(feedback(main)).not.toMatch(counts)
  await submit(main, true)
  await posted()
  expect(controls(main).picker.disabled).toBe(true)
  expect(controls(main).source.disabled).toBe(true)
  expect(controls(main).confirm.disabled).toBe(true)
  expect(feedback(main)).not.toMatch(counts)
  await finish()
  expect(feedback(main)).toMatch(counts)
  cleared(main)
  expect(network).toHaveBeenCalledTimes(1)
})
it('不能沿用旧文件：拖入多份后必须重选；来源按原规则拒绝空值、控制符和过长文本', async () => {
  const main = await render()
  await prepare(main)
  const zone = controls(main).picker.closest('label')
  if (!zone) throw Error('Missing drop target')
  await act(async () => {
    const files = Object.assign(new FileList(), [file(), file()])
    zone.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files } }))
  })
  expect(controls(main).confirm.disabled).toBe(true)
  await choose(main)
  for (const invalid of ['   ', 'x\ny', 'x\u202Ey', '灯'.repeat(301)]) {
    await type(main, invalid)
    expect(controls(main).confirm.disabled).toBe(true)
  }
  const origin = '🔆'.repeat(300)
  await type(main, origin)
  expect(network).not.toHaveBeenCalled()
  network.mockResolvedValueOnce(Response.json({ imported: 0, skipped: 3 }))
  await submit(main)
  await posted(csv, origin)
  expect(feedback(main)).toMatch(/已导入\s*0.*跳过\s*3/)
})
it.each([
  ['UTF-8 解码失败', new Uint8Array([101, 109, 97, 105, 108, 10, 0xff, 0xff])],
  ['文件本身超过上限', 'z'.repeat(65537)],
] as const)('%s：不能发出请求', async (_, body) => {
  const main = await render()
  await type(main, dataSource)
  await choose(main, file(body))
  if (!controls(main).confirm.disabled) await submit(main)
  expect(network).not.toHaveBeenCalled()
  expect(feedback(main).trim()).not.toBe('')
  expect(feedback(main)).not.toMatch(/已导入\s*\d/)
})

// 这两份样本均为 #268 解析器接受的 100 条；唯一区别是 JSON 编码后是否超出字节上限。
function boundary(bytes: number) {
  const rows = Array.from({ length: 100 }, (_, i) => i + '@example.test,' + '灯'.repeat(200))
  const content = () => ['email,name', ...rows].join('\n')
  const length = () => new TextEncoder().encode(JSON.stringify({ csv: content(), dataSource })).length
  const pad = bytes - length()
  for (let i = 0; i < rows.length; i++) rows[i] = 'x'.repeat(Math.floor(pad / rows.length) + (i < pad % rows.length ? 1 : 0)) + rows[i]
  expect(length()).toBe(bytes)
  expect(parseBuyerContactImport({ csv: content(), dataSource })?.total).toBe(100)
  expect(file(content()).size).toBeLessThan(65536)
  return content()
}
it('文件小于 64 KiB 但 JSON 超 1 字节时本地拦截；正好 65536 字节可明确提交一次', async () => {
  const main = await render('/customers/import', 'en')
  await type(main, dataSource)
  await choose(main, file(boundary(65537)))
  if (!controls(main).confirm.disabled) await submit(main)
  expect(feedback(main)).toMatch(/too large|size limit|too big/i)
  expect(network).not.toHaveBeenCalled()
  const full = boundary(65536)
  await prepare(main, file(full))
  network.mockResolvedValueOnce(Response.json({ imported: 100, skipped: 0 }))
  await submit(main)
  await posted(full)
  expect(feedback(main)).toMatch(/imported\s*100.*skipped\s*0/i)
})
it.each([
  [400, 'invalid_input', /format/i],
  [401, 'unauthenticated', /sign in/i],
  [403, 'forbidden', /permission|access|not allowed/i],
  [413, 'invalid_input', /too large|size limit|too big/i],
  [415, 'invalid_input', /format/i],
  [503, 'external_unavailable', unknown],
] as const)('%i：安全区分拒绝和无法确认，绝不回显或自动重试', async (status, code, message) => {
  const main = await render('/customers/import', 'en')
  network.mockResolvedValueOnce(Response.json({ code, detail: 'private-detail-731' }, { status }))
  await prepare(main)
  await submit(main)
  await posted()
  expect(feedback(main)).toMatch(message)
  expect(feedback(main)).not.toMatch(/imported\s*\d/i)
  if (status === 401) expect(main.querySelector('a[href="/login"]')).not.toBeNull()
  if ([401, 403, 503].includes(status)) cleared(main)
})
it.each([
  ['断线', null],
  ['数量为负', { imported: -1, skipped: 4 }],
  ['非整数', { imported: 1.5, skipped: 1.5 }],
  ['字符串计数', { imported: '2', skipped: 1 }],
  ['总数为零', { imported: 0, skipped: 0 }],
  ['总数超限', { imported: 100, skipped: 1 }],
  ['额外数据', { ...result, detail: 'private-detail-731' }],
] as const)('%s：可能已写入，提示先核实，不重发也不推算成功结果', async (_, body) => {
  const main = await render()
  if (body === null) network.mockRejectedValueOnce(new Error('private-detail-731'))
  else network.mockResolvedValueOnce(Response.json(body))
  await prepare(main)
  await submit(main)
  await posted()
  expect(feedback(main)).toMatch(unknown)
  expect(feedback(main)).not.toMatch(/已导入\s*\d|已跳过\s*\d/)
  cleared(main)
})
it('会话切换不继承选中内容；先前商户的迟到成功不能写入当前视图或触发重发', async () => {
  const main = await render()
  const finish = pending()
  await prepare(main)
  await submit(main)
  await posted()
  readSession.mockResolvedValue({ tenantId: 'other-tenant', userId: 'member-731' })
  const next = await render()
  cleared(next)
  await finish()
  expect(feedback(next)).not.toMatch(/已导入|已跳过/)
  cleared(next)
  expect(network).toHaveBeenCalledTimes(1)
})
