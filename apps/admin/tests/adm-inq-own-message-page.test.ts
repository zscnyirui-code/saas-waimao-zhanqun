// @vitest-environment happy-dom
// #891 · D2-02 / D2-08：真实桌面页、Next 动作和 #864 仓储，仅注入合成会话、#841 摘要与离线查询回包。
// 不连接数据库或用户账户，不读联系人或其他资料；实际权限与分配条件由 #864 的迁移验收覆盖。

import type { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import * as messagePort from '@platform/db-repositories/own-inquiry-message'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InquiriesPage from '@/app/inquiries/page'
import { AppShell } from '@/components/app-shell'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'

type Read = typeof listAssignedMemberInquiryInboxInDb
type Batch = Awaited<ReturnType<Read>>
const { session, connect, read } = vi.hoisted(() => ({ session: vi.fn(), connect: vi.fn(), read: vi.fn<Read>() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession: session, SESSION_COOKIE: 'fixture' }))
vi.mock('@/server/db', () => ({ getDb: connect }))
vi.mock('@platform/db-repositories/inquiry-member-assigned-inbox', () => ({ listAssignedMemberInquiryInboxInDb: read }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))
const query = vi.fn()
const asTenant = vi.fn((_scope: unknown, run: (tx: { query: typeof query }) => unknown) => run({ query }))
const syntheticDb = { asTenant }
const id = (n: number) => 'd2857000-0000-4000-8000-' + String(n).padStart(12, '0')
const identity = { tenantId: id(1), userId: id(2) }
const item = (n: number): Batch['items'][number] => ({
  id: id(n),
  status: n % 2 ? 'LOST' : 'NEW',
  channel: n % 2 ? 'EMAIL' : 'WEB_FORM',
  receivedAtIso: '2026-12-02T03:04:05.123Z',
})
const full = Array.from({ length: 20 }, (_, i) => item(i + 101))
const cursor = Buffer.from('v1|2026-12-02T03:04:05.123456Z|2026-12-02T03:04:05.123457Z|' + id(120)).toString('base64url')
const first = { items: full, nextCursor: cursor }
const pair = { items: [item(101), item(102)], nextCursor: null }
const single = (n: number) => ({ items: [item(n)], nextCursor: null })
const network = vi.fn()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.spyOn(messagePort, 'getOwnInquiryMessageInDb')
  query.mockReset().mockRejectedValue(new Error('Unexpected offline query'))
  asTenant.mockClear()
  session.mockReset().mockResolvedValue(identity)
  read.mockReset().mockRejectedValue(new Error('unexpected-assigned-read'))
  connect.mockReset().mockResolvedValue(syntheticDb)
  vi.stubGlobal('fetch', network.mockReset())
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  const messages = vi.mocked(messagePort.getOwnInquiryMessageInDb).mock.calls.slice()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(query.mock.calls.length).toBe(asTenant.mock.calls.length)
  for (const [scope] of asTenant.mock.calls) expect(scope).toMatchObject({ ...identity, actor: 'MEMBER', readOnly: true })
  for (const args of messages) {
    expect(args).toHaveLength(4)
    expect(args[0]).toBe(syntheticDb)
    expect(args.slice(1, 3)).toEqual([identity.tenantId, identity.userId])
  }
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

function desktop() {
  const panel = host.querySelector<HTMLElement>('main [data-desktop-section=inquiries]')
  if (!panel) throw Error('Expected D02')
  return panel
}
function checkbox() {
  const check = desktop().querySelector<HTMLButtonElement>('button[role=checkbox]')
  if (!check) throw Error('Missing mine-only checkbox')
  expect(check.textContent).toContain(getSalesDesktopCopy(locale).inquiries.mineOnly)
  return check
}
async function render() {
  const page = await InquiriesPage({ searchParams: Promise.resolve({}) })
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/inquiries')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
  expect(checkbox().getAttribute('aria-checked')).toBe('false')
  expect(desktop().querySelector('a[href="/inquiries/escalation"]')).not.toBeNull()
}
function action(label: RegExp) {
  return Array.from(desktop().querySelectorAll('button')).find((el) => label.test((el.getAttribute('aria-label') ?? el.textContent ?? '').trim()))
}
async function click(button: HTMLButtonElement | undefined) {
  if (!button) throw Error('Missing explicit action')
  expect(button.disabled).toBe(false)
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  button.focus()
  expect(document.activeElement === button).toBe(true)
  await act(async () => button.click())
}
function queries(...after: (string | null)[]) {
  expect(read).toHaveBeenCalledTimes(after.length)
  if (after.length) expect(connect).toHaveBeenCalled()
  expect(session.mock.calls.length).toBeGreaterThanOrEqual(after.length + 1)
  read.mock.calls.forEach(([db, tenant, user, options], i) => {
    expect(db).toBe(syntheticDb)
    expect([tenant, user]).toEqual([identity.tenantId, identity.userId])
    expect(options?.after ?? null).toBe(after[i])
    expect(Object.keys(options ?? {}).filter((k) => k !== 'after')).toEqual([])
  })
  const html = desktop().innerHTML
  for (const internal of [identity.userId, identity.tenantId, 'private-fixture-error', cursor]) expect(html).not.toContain(internal)
}
async function open() {
  await render()
  queries()
  expect(connect).not.toHaveBeenCalled()
  await click(checkbox())
  expect(checkbox().getAttribute('aria-checked')).toBe('true')
  queries(null)
}

const original = '  Fixture alpha\n\t<em>Sample</em> [text](https://fixture.example.test/read)\n  第二段\nنص تجريبي  '
const newer = 'Fixture beta 03'
const result = (n: number, message: string) => ({ rows: [{ visible: true, id: id(n), message }] })
const more = /下一页|next page/i,
  refresh = /^刷新$|^refresh$/i
function deferred() {
  let resolve!: (batch: ReturnType<typeof result>) => void
  query.mockReturnValueOnce(
    new Promise<ReturnType<typeof result>>((done) => {
      resolve = done
    }),
  )
  return async (n: number, message: string) => act(async () => resolve(result(n, message)))
}
function count(...numbers: number[]) {
  expect(vi.mocked(messagePort.getOwnInquiryMessageInDb).mock.calls.map((call) => call[3])).toEqual(numbers.map(id))
  expect(query).toHaveBeenCalledTimes(numbers.length)
  expect(session.mock.calls.length).toBeGreaterThanOrEqual(1 + read.mock.calls.length + numbers.length)
}
function hidden() {
  expect(host.textContent).not.toMatch(/Fixture alpha|Fixture beta|fixture\.example\.test|private-fixture-error/)
}
function literal(text: string) {
  const matches = Array.from(desktop().querySelectorAll('*')).filter((el) => el.textContent === text)
  const leaf = matches.at(-1)
  if (!leaf) throw Error('Missing exact original message')
  expect(leaf.closest('a,button,[hidden],[aria-hidden=true],textarea')).toBeNull()
  expect(leaf.querySelector('a,em,script,img,iframe,button,input')).toBeNull()
  expect(desktop().querySelector('a[href*="fixture.example.test"]')).toBeNull()
  expect(desktop().querySelector('form,textarea,[contenteditable=true]')).toBeNull()
  expect(host.textContent?.split(text)).toHaveLength(2)
}
function opener(n: number) {
  const row = Array.from(desktop().querySelectorAll('tbody tr')).find((tr) => tr.querySelector('th[scope=row]')?.textContent?.includes(id(n)))
  if (!row) throw Error('Missing assigned summary')
  expect(row.querySelector('time')?.getAttribute('datetime')).toBe(item(n).receivedAtIso)
  expect(Array.from(row.querySelectorAll('button,a')).some((el) => el.textContent?.includes(id(n)))).toBe(false)
  const label = locale === 'en' ? /(view|read|show|open) (?:the )?(?:original|message)/i : /查看原文|查看询盘原文|查看来信原文/
  const control = Array.from(row.querySelectorAll('button')).find((b) => label.test(b.textContent?.trim() ?? ''))
  if (!control) throw Error('Missing view original button in assigned row')
  expect(control.type).toBe('button')
  return control
}
function close() {
  return action(/关闭原文|收起原文|隐藏原文|关闭询盘原文|close (?:the )?(?:original|message)|hide (?:the )?(?:original|message)|^close$|^关闭$/i)
}
function feedback() {
  return Array.from(desktop().querySelectorAll('[role=alert],[role=status],[aria-live]'), (el) => el.textContent).join(' ')
}
async function start(page: Batch = pair) {
  read.mockResolvedValueOnce(page)
  await open()
  hidden()
  count()
}
async function keyboard(b: HTMLButtonElement, key: 'Enter' | ' ') {
  expect(b.disabled).toBe(false)
  expect(b.tabIndex).toBeGreaterThanOrEqual(0)
  b.focus()
  expect(document.activeElement === b).toBe(true)
  b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  count()
  const send = (type: string) => b.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') b.click()
    const up = send('keyup')
    if (down && up && key === ' ') b.click()
  })
}
describe.each(['zh-CN', 'en'] as const)('#891 · %s', (lang) => {
  beforeEach(() => {
    locale = lang
  })
  const en = lang === 'en'
  const denied = en ? /permission|not authorized|not allowed|access denied|no access/i : /权限|无权|不允许/
  const missing = en
    ? /not (?:assigned|found|available)|no (?:longer|matching)|not in|does not match|outside/i
    : /不再|未匹配|无匹配|不在|未找到|没有匹配|不属于/
  const failed = en ? /temporarily|unavailable|could not|cannot|unable|failed/i : /暂时|无法|失败|未能/
  it('默认页、移动页及显式只看本人摘要不预读原文', async () => {
    await start(first)
    expect(host.querySelector('main [role=tablist]')).not.toBeNull()
    expect(desktop().querySelectorAll('tbody time')).toHaveLength(20)
    expect(desktop().querySelectorAll('tbody th[scope=row]')).toHaveLength(20)
    await click(checkbox())
    hidden()
    count()
  })
  it('明确键盘打开才以当前会话读该行，展示原文与换行；关闭后重新取而非使用缓存', async () => {
    await start()
    const finish = deferred()
    await keyboard(opener(102), en ? ' ' : 'Enter')
    count(102)
    expect(feedback()).toMatch(en ? /loading|reading|retrieving/i : /读取|加载|查询/)
    hidden()
    await finish(102, original)
    literal(original)
    await click(close())
    hidden()
    query.mockResolvedValueOnce(result(102, newer))
    await click(opener(102))
    count(102, 102)
    literal(newer)
    expect(desktop().textContent).not.toContain('Fixture alpha')
    queries(null)
  })
  it('切换行立即撤下原文，前一行迟到的回包不能替换当前行', async () => {
    await start()
    query.mockResolvedValueOnce(result(101, original))
    await click(opener(101))
    literal(original)
    const late = deferred()
    await click(opener(102))
    hidden()
    query.mockResolvedValueOnce(result(101, newer))
    await click(opener(101))
    await late(102, original)
    count(101, 102, 101)
    literal(newer)
    expect(desktop().textContent).not.toContain('Fixture alpha')
  })
  it('用户在读取中关闭，迟到回包不得重新展开', async () => {
    await start()
    const late = deferred()
    await click(opener(101))
    await click(close())
    await late(101, original)
    hidden()
    count(101)
  })
  it.each(['refresh', 'next', 'filter', 'view'] as const)('%s 切换后不保留旧正文或显示旧请求', async (kind) => {
    await start(first)
    query.mockResolvedValueOnce(result(101, original))
    await click(opener(101))
    literal(original)
    const leave = async () => {
      if (kind === 'view') return render()
      if (kind === 'filter') return click(checkbox())
      read.mockResolvedValueOnce(kind === 'next' ? single(121) : first)
      await click(action(kind === 'next' ? more : refresh))
    }
    await leave()
    hidden()
    count(101)
    if (kind === 'view' || kind === 'filter') {
      read.mockResolvedValueOnce(first)
      await click(checkbox())
    } else if (kind === 'next') {
      queries(null, cursor)
      read.mockResolvedValueOnce(first)
      await click(action(refresh))
    } else queries(null, null)
    const late = deferred()
    await click(opener(102))
    await leave()
    await late(102, original)
    hidden()
    count(101, 102)
  })
  it.each(['none', 'forbidden', 'failed', 'expired'] as const)('%s 明确区分状态、不泄露错误内容，不再自动读取', async (kind) => {
    await start()
    query.mockResolvedValueOnce(result(101, original))
    await click(opener(101))
    literal(original)
    if (kind === 'none') query.mockResolvedValueOnce({ rows: [{ visible: false, id: null }] })
    else if (kind === 'forbidden') query.mockResolvedValueOnce({ rows: [] })
    else if (kind === 'failed') query.mockRejectedValueOnce(new Error('private-fixture-error'))
    else session.mockResolvedValueOnce(null)
    await click(opener(102))
    hidden()
    const message = feedback()
    if (kind === 'expired') {
      expect(message).toMatch(en ? /expired|sign in|log in/i : /登录|会话/)
      count(101)
    } else {
      expect(message).toMatch(kind === 'none' ? missing : kind === 'forbidden' ? denied : failed)
      if (kind !== 'forbidden') expect(message).not.toMatch(denied)
      count(101, 102)
    }
    queries(null)
  })
})
