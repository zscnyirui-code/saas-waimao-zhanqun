// @vitest-environment happy-dom
// A6-05 / R-071：真实商户入口、会话守卫和双语视图；用合成响应模拟读、提交前复读、一次保存和回读。
// 客户端复读不是事务保证。#267、#453 的角色、持久化与审计由原隔离库测试验证，不触发任何通知。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import InquiriesPage from '@/app/inquiries/page'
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

const endpoint = '/api/notifications/inquiry-escalation'
const member = { tenantId: 'fixture-team', userId: 'fixture-member' }
const original = { remindMinutes: 73, escalateMinutes: 219 }
const reversed = { remindMinutes: 1440, escalateMinutes: 1 }
// Owner-approved 2026-12-28 (A5): reversed timing is rejected, so flows that
// exercise saving use a valid changed pair; reversed is only for rejection.
const changedPair = { remindMinutes: 90, escalateMinutes: 300 }
const other = { remindMinutes: 1, escalateMinutes: 10080 }
const saved = (changed = true) => Response.json({ changed })
const failure = (status: number, code: string) => Response.json({ code, detail: 'private-detail' }, { status })
const edit = /^调整$|^Edit$/i,
  save = /^保存$|^Save$/i,
  cancel = /^取消$|^Cancel$/i,
  reload = /^重新读取$|^Reload$/i
const labels = {
  en: {
    title: /inquiry reminders and escalation/i,
    remindMinutes: /unread reminder.*minutes/i,
    escalateMinutes: /unhandled escalation.*minutes/i,
    permission: /permission.*member|member.*permission/i,
  },
  'zh-CN': { title: /询盘提醒与升级/, remindMinutes: /未读提醒.*分钟/, escalateMinutes: /未处理升级.*分钟/, permission: /成员管理权限|管理成员.*权限/ },
}
const keys = ['remindMinutes', 'escalateMinutes'] as const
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
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    if (method === 'GET') {
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.cache ?? req?.cache).toBe('no-store')
    } else {
      expect(method).toBe('POST')
      expect(new Headers(init?.headers ?? req?.headers).get('content-type')).toMatch(/^application\/json(?:;|$)/i)
    }
  }
})
async function render(path: '/inquiries' | '/inquiries/escalation' = '/inquiries/escalation') {
  const entry = '../src/app/inquiries/escalation/page.tsx'
  const page: ReactElement<Parameters<typeof AppShell>[0]> =
    path === '/inquiries' ? await InquiriesPage({ searchParams: Promise.resolve({}) }) : await (await import(entry)).default()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(path)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw Error('Missing main')
  return main
}
function requests(...methods: string[]) {
  expect(network.mock.calls.map(([input, init]) => (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase())).toEqual(methods)
}
async function payload(want: typeof original) {
  const call = network.mock.calls[2]
  if (!call) throw Error('Missing save after fresh read')
  const [input, init] = call
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null)
  if (typeof body !== 'string') throw Error('Expected JSON text')
  expect(JSON.parse(body)).toStrictEqual(want)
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
function action(main: Element, name: RegExp) {
  return Array.from(main.querySelectorAll('button')).find((el) => name.test(el.textContent?.trim() ?? ''))
}
async function click(main: Element, name: RegExp, twice = false) {
  const trigger = action(main, name)
  if (!trigger) throw Error('Missing action ' + name)
  expect(trigger.disabled).toBe(false)
  focus(trigger)
  await act(async () => {
    trigger.click()
    if (twice) trigger.click()
  })
}
function field(main: Element, key: keyof typeof original) {
  const label = Array.from(main.querySelectorAll('label')).find((el) => labels[locale][key].test(el.textContent ?? ''))
  const input = Array.from(main.querySelectorAll('input')).find((el) => label && (label.contains(el) || el.id === label.htmlFor))
  if (!input) throw Error('Missing labeled ' + key)
  return input
}
async function type(main: Element, key: keyof typeof original, value: string) {
  const input = field(main, key)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing native input')
  focus(input)
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function safe(main: Element) {
  expect(main.innerHTML).not.toMatch(/fixture-team|fixture-member|private-detail/)
  for (const link of main.querySelectorAll('a')) expect(['/inquiries', '/login']).toContain(link.getAttribute('href'))
}
function readOnly(main: Element, want: typeof original) {
  safe(main)
  expect(main.querySelector('input,textarea,select,[contenteditable=true]')).toBeNull()
  expect(action(main, save)).toBeUndefined()
  const rows = Array.from(main.querySelectorAll('[data-slot=data-row]'), (el) => el.textContent ?? '')
  expect(rows).toHaveLength(2)
  for (const key of keys) {
    const row = rows.find((text) => labels[locale][key].test(text))
    expect(row?.match(/[0-9]+/g)).toEqual([String(want[key])])
  }
}
function problem(main: Element, pattern: RegExp) {
  safe(main)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(pattern)
  expect(main.querySelector('input,textarea,select,[data-slot=data-row]')).toBeNull()
  expect(action(main, save)).toBeUndefined()
  expect(action(main, edit)).toBeUndefined()
  expect(main.textContent).not.toMatch(/已保存|已生效|\b73\b|\b219\b/)
}
async function dirty() {
  network.mockResolvedValueOnce(Response.json(original))
  const main = await render()
  readOnly(main, original)
  await click(main, edit)
  for (const key of keys) await type(main, key, String(changedPair[key]))
  requests('GET')
  return main
}

it.each(['/inquiries', '/inquiries/escalation'] as const)('%s：原登录守卫先于所有读取', async (path) => {
  readSession.mockResolvedValueOnce(null)
  await expect(render(path)).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  requests()
})
it.each([
  ['zh-CN', 320, { remindMinutes: 1440, escalateMinutes: 1440 }, true, /已保存/],
  ['en', 1440, other, false, /no change/i],
] as const)('%s，宽 %i：原询盘页无预读，独立只读页；改变后一次明确保存，复读通过才写，回读才确认', async (lang, width, next, changed, message) => {
  locale = lang
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width, height: 780 })
  const list = await render('/inquiries')
  expect(list.querySelector('[role=tablist]')).not.toBeNull()
  const entry = list.querySelector<HTMLAnchorElement>('a[href="/inquiries/escalation"]')
  if (!entry) throw Error('Missing inquiry settings link')
  expect(entry.textContent).toMatch(labels[lang].title)
  focus(entry)
  requests()
  const ready = pending()
  const main = await render()
  expect(main.querySelector('h1')?.textContent).toMatch(labels[lang].title)
  const back = main.querySelector<HTMLAnchorElement>('a[href="/inquiries"]')
  if (!back) throw Error('Missing inquiries link')
  focus(back)
  expect(main.querySelector('input,[data-slot=data-row]')).toBeNull()
  await ready(Response.json(original))
  readOnly(main, original)
  await click(main, edit)
  expect(main.textContent).toMatch(labels[lang].permission)
  expect(action(main, save)?.disabled).toBe(true)
  for (const key of keys) {
    expect(field(main, key).value).toBe(String(original[key]))
    await type(main, key, String(next[key]))
  }
  requests('GET')
  const preflight = pending(),
    posted = pending(),
    readback = pending()
  await click(main, save, true)
  requests('GET', 'GET')
  await preflight(Response.json(original))
  requests('GET', 'GET', 'POST')
  await payload(next)
  await posted(saved(changed))
  requests('GET', 'GET', 'POST', 'GET')
  expect(main.textContent).not.toMatch(message)
  await readback(Response.json(next))
  readOnly(main, next)
  expect(main.textContent).toMatch(message)
  requests('GET', 'GET', 'POST', 'GET')
})
it('拒绝无效和越界分钟，撤销或取消调整均不提交、不探测写权限', async () => {
  const main = await dirty()
  for (const key of keys) {
    for (const bad of ['', '0', '-1', '1.5', '1e2', key === 'remindMinutes' ? '1441' : '10081']) {
      await type(main, key, bad)
      expect(action(main, save)?.disabled).toBe(true)
    }
    await type(main, key, String(original[key]))
  }
  expect(action(main, save)?.disabled).toBe(true)
  await type(main, 'remindMinutes', '5')
  expect(action(main, save)?.disabled).toBe(false)
  await click(main, cancel)
  readOnly(main, original)
  requests('GET')
})
it.each([
  ['缺字段', { remindMinutes: 5 }],
  ['额外字段', { ...original, actor: 'private-detail' }],
  ['提醒超限', { ...original, remindMinutes: 1441 }],
  ['升级超限', { ...original, escalateMinutes: 10081 }],
  ['数字字符串', { ...original, remindMinutes: '5' }],
  ['非整数', { ...original, escalateMinutes: 4.5 }],
  ['零值', { ...original, remindMinutes: 0 }],
  ['不可用', null],
] as const)('首读%s：无权自填默认值，重新读取才能获得有效设置', async (_, data) => {
  network.mockResolvedValueOnce(data ? Response.json(data) : failure(503, 'external_unavailable'))
  const main = await render()
  problem(main, /无法|暂时|不可用|失败/)
  requests('GET')
  network.mockResolvedValueOnce(Response.json({ remindMinutes: 5, escalateMinutes: 30 }))
  await click(main, reload)
  readOnly(main, { remindMinutes: 5, escalateMinutes: 30 })
  requests('GET', 'GET')
})
it.each(keys)('保存前 %s 已变化：不覆盖、不复用旧值，须主动读取', async (key) => {
  const main = await dirty()
  const latest = { ...original, [key]: original[key] + 1 }
  network.mockResolvedValueOnce(Response.json(latest))
  await click(main, save)
  problem(main, /已变更|已更改|变化/)
  requests('GET', 'GET')
  network.mockResolvedValueOnce(Response.json(latest))
  await click(main, reload)
  readOnly(main, latest)
  requests('GET', 'GET', 'GET')
})
it('保存前复读不可用不是许可，不能发 POST', async () => {
  const main = await dirty()
  network.mockResolvedValueOnce(failure(503, 'external_unavailable'))
  await click(main, save)
  problem(main, /无法|暂时|不可用|失败/)
  requests('GET', 'GET')
})
it.each(['network', '503', 'missing changed', 'invalid changed', 'read failed', 'mismatch'] as const)(
  '保存后 %s 不当作生效，不重发，只能主动重读确认',
  async (kind) => {
    const main = await dirty()
    network.mockResolvedValueOnce(Response.json(original))
    const accepted = kind === 'read failed' || kind === 'mismatch'
    if (kind === 'network') network.mockRejectedValueOnce(new Error('private-detail'))
    else if (kind === '503') network.mockResolvedValueOnce(failure(503, 'external_unavailable'))
    else if (accepted)
      network.mockResolvedValueOnce(saved()).mockResolvedValueOnce(kind === 'read failed' ? failure(503, 'external_unavailable') : Response.json(other))
    else network.mockResolvedValueOnce(Response.json(kind === 'missing changed' ? {} : { changed: 'true' }))
    await click(main, save)
    const methods = accepted ? ['GET', 'GET', 'POST', 'GET'] : ['GET', 'GET', 'POST']
    requests(...methods)
    await payload(changedPair)
    problem(main, /无法确认|结果不明/)
    network.mockResolvedValueOnce(Response.json(other))
    await click(main, reload)
    requests(...methods, 'GET')
    readOnly(main, other)
  },
)
it.each([
  ['初次读取', 401, ['GET']],
  ['刷新', 403, ['GET', 'GET']],
  ['预检', 403, ['GET', 'GET']],
  ['提交', 403, ['GET', 'GET', 'POST']],
  ['回读', 401, ['GET', 'GET', 'POST', 'GET']],
] as const)('%s 返回 %i：清空旧视图，没有默认值或再次提交', async (stage, status, methods) => {
  const denied = failure(status, status === 401 ? 'unauthenticated' : 'forbidden')
  let main: Element
  if (stage === '初次读取') {
    network.mockResolvedValueOnce(denied)
    main = await render()
  } else if (stage === '刷新') {
    network.mockResolvedValueOnce(Response.json(original)).mockResolvedValueOnce(denied)
    main = await render()
    await click(main, /^刷新$/)
  } else {
    main = await dirty()
    if (stage !== '预检') network.mockResolvedValueOnce(Response.json(original))
    if (stage === '回读') network.mockResolvedValueOnce(saved())
    network.mockResolvedValueOnce(denied)
    await click(main, save)
  }
  requests(...methods)
  problem(main, status === 401 ? /登录/ : /权限|无权/)
  expect(Boolean(main.querySelector('a[href="/login"]'))).toBe(status === 401)
})
it.each(['preflight', 'post', 'readback'] as const)('在 %s 等待中更换服务端视图，旧回执不能保存、重读或覆盖', async (stage) => {
  const main = await dirty()
  const methods = ['GET', 'GET']
  if (stage !== 'preflight') {
    network.mockResolvedValueOnce(Response.json(original))
    methods.push('POST')
  }
  if (stage === 'readback') {
    network.mockResolvedValueOnce(saved())
    methods.push('GET')
  }
  const finish = pending()
  await click(main, save)
  requests(...methods)
  readSession.mockResolvedValueOnce({ ...member, tenantId: 'fixture-team-b' })
  network.mockResolvedValueOnce(Response.json(other))
  const next = await render()
  readOnly(next, other)
  await finish(stage === 'post' ? saved() : Response.json(stage === 'readback' ? reversed : original))
  requests(...methods, 'GET')
  readOnly(next, other)
})

it('升级早于提醒：保存被禁用并给出明确提示，不发 POST（owner 2026-12-28 批准 A5）', async () => {
  network.mockResolvedValueOnce(Response.json(original))
  const main = await render()
  readOnly(main, original)
  await click(main, edit)
  for (const key of keys) await type(main, key, String(reversed[key]))
  expect(action(main, save)?.disabled).toBe(true)
  expect(main.querySelector('[role=alert]')?.textContent).toMatch(/升级时间不能早于提醒时间/)
  requests('GET')
  await type(main, 'escalateMinutes', '1440')
  expect(action(main, save)?.disabled).toBe(false)
  requests('GET')
})
