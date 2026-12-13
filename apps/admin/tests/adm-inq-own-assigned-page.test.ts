// @vitest-environment happy-dom
// D2-01 / A2-06 · #857：真实页面、会话入口与桌面控件；所有身份和回包均为合成。
// 只替换会话解析、连接和 #841 的已授权读取端口。排序、20+1 边界和数据库权限由仓储自身测试覆盖。
import { AppError } from '@platform/core'
import type { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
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
const syntheticDb = {}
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
const empty = { items: [], nextCursor: null }
const single = (n: number) => ({ items: [item(n)], nextCursor: null })
const network = vi.fn()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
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
function deferred() {
  let resolve!: (value: Batch) => void
  read.mockReturnValueOnce(
    new Promise<Batch>((done) => {
      resolve = done
    }),
  )
  return async (value: Batch) => act(async () => resolve(value))
}
const more = /下一页|更早|继续查看|加载更多|next page|older|load more/i
const refresh = /刷新|重新读取|重新加载|refresh|reload|read again/i
function ordered(items: Batch['items']) {
  const panel = desktop()
  let offset = -1
  for (const { id, receivedAtIso } of items) {
    const pos = panel.textContent?.indexOf(id) ?? -1
    expect(pos).toBeGreaterThan(offset)
    offset = pos
    expect(Array.from(panel.querySelectorAll('time')).filter((el) => el.dateTime === receivedAtIso && el.textContent?.trim()).length).toBeGreaterThanOrEqual(
      items.filter((item) => item.receivedAtIso === receivedAtIso).length,
    )
  }
  expect(panel.textContent).not.toContain(getSalesDesktopCopy(locale).inquiries.panes.emptyTitle)
  expect(panel.querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()
  expect(Array.from(panel.querySelectorAll('button,a')).some((el) => items.some((row) => el.textContent?.includes(row.id)))).toBe(false)
}

describe.each(['zh-CN', 'en'] as const)('ADM-INQ-OWN-ASSIGNED-PAGE · %s', (language) => {
  beforeEach(() => {
    locale = language
  })
  const en = language === 'en'
  const loading = en ? /loading|reading|retrieving/i : /加载|读取|查询/
  const noResults = en ? /no (?:inquiries|assigned|assignments)|nothing assigned|none assigned/i : /暂无|尚无|没有/
  const denied = en ? /permission|not authorized|not allowed|no access|access denied/i : /无权|权限|不允许/
  const cursorError = en ? /cursor|page (?:position|token|expired)|invalid page/i : /游标|分页位置|翻页标记|分页标记/
  const unavailable = en ? /unavailable|could not|unable to|failed|cannot|couldn.t/i : /暂时|失败|无法读取|未能/
  it('默认无读取，原状态选择及手机端内容不触发本人分单', async () => {
    await render()
    const entries = desktop().querySelectorAll<HTMLButtonElement>('[data-slot=segmented-control-item]')
    expect(entries).toHaveLength(7)
    // 原有分段按钮采用 roving tabIndex；未选中按钮可由指针直接激活。
    await act(async () => entries[1]?.click())
    expect(entries[1]?.getAttribute('data-state')).toBe('on')
    expect(checkbox().getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('main [role=tablist]')).not.toBeNull()
    queries()
  })
  it('显式开启后才读；显示加载，再呈现四项真实摘要与流失，不冒充店铺总数或回复入口', async () => {
    const finish = deferred()
    await open()
    const panel = desktop()
    expect(panel.querySelector('[aria-busy=true]') !== null || loading.test(panel.textContent ?? '')).toBe(true)
    expect(panel.textContent).not.toContain(getSalesDesktopCopy(locale).inquiries.panes.emptyTitle)
    await finish(single(101))
    ordered([item(101)])
    expect(desktop().textContent).toMatch(en ? /\bLost\b/i : /流失/)
    expect(desktop().textContent?.replace(getSalesDesktopCopy(locale).inquiries.subtitle, '')).toMatch(en ? /\be-?mail\b/i : /邮件|邮箱|EMAIL/i)
    expect(desktop().textContent).not.toMatch(en ? /total\s*:?\s*1\b/i : /共\s*1\s*(条|封|个)/)
    expect(action(more)).toBeUndefined()
    queries(null)
  })
  it('按原顺序展示 20 条；只将返回的完整游标交给下一页，不从 ID 或时间重算', async () => {
    read.mockResolvedValueOnce(first).mockResolvedValueOnce(single(121))
    await open()
    ordered(full)
    queries(null)
    await click(action(more))
    queries(null, cursor)
    ordered([item(121)])
    expect(action(more)).toBeUndefined()
  })
  it('恰好二十条但无继续游标，不能猜有下一页', async () => {
    read.mockResolvedValueOnce({ items: full, nextCursor: null })
    await open()
    ordered(full)
    expect(action(more)).toBeUndefined()
    queries(null)
  })
  it('刷新重新读取首页，不沿用旧列表，授权空集不是失败', async () => {
    read.mockResolvedValueOnce(single(105)).mockResolvedValueOnce(empty)
    await open()
    ordered([item(105)])
    await click(action(refresh))
    queries(null, null)
    expect(desktop().textContent).not.toContain(id(105))
    expect(desktop().textContent).toMatch(noResults)
    expect(desktop().textContent).not.toMatch(denied)
    expect(desktop().textContent).not.toContain(getSalesDesktopCopy(locale).inquiries.panes.emptyTitle)
    expect(action(more)).toBeUndefined()
  })
  it('端口明确无权时不把空集或上次读取当成有效结果', async () => {
    read.mockResolvedValueOnce(first).mockRejectedValueOnce(new AppError('forbidden', 'private-fixture-error'))
    await open()
    await click(action(more))
    queries(null, cursor)
    expect(desktop().textContent).toMatch(denied)
    expect(desktop().textContent).not.toContain(id(101))
    expect(desktop().textContent).not.toContain(getSalesDesktopCopy(locale).inquiries.panes.emptyTitle)
  })
  it('服务端拒绝已返回的翻页位置，明确与无权、首读故障区分，不循环读取', async () => {
    read.mockResolvedValueOnce(first).mockRejectedValueOnce(new AppError('invalid_input', 'private-fixture-error'))
    await open()
    await click(action(more))
    queries(null, cursor)
    expect(desktop().textContent).toMatch(cursorError)
    expect(desktop().textContent).not.toMatch(denied)
  })
  it('读取故障提示安全，不显示异常原文，无自动重试', async () => {
    read.mockRejectedValueOnce(new Error('private-fixture-error'))
    await open()
    expect(desktop().textContent).toMatch(unavailable)
    expect(desktop().textContent).not.toMatch(denied)
    expect(desktop().textContent).not.toContain(getSalesDesktopCopy(locale).inquiries.panes.emptyTitle)
    queries(null)
  })
  it('关闭后旧数据消失，重开只读首页，不复用分单结果', async () => {
    read.mockResolvedValueOnce(first).mockResolvedValueOnce(single(151))
    await open()
    await click(checkbox())
    expect(checkbox().getAttribute('aria-checked')).toBe('false')
    expect(desktop().textContent).not.toContain(id(101))
    queries(null)
    await click(checkbox())
    queries(null, null)
    ordered([item(151)])
    expect(desktop().textContent).not.toContain(id(101))
  })
  it('慢响应在用户关闭并重新打开后才到，不得替换新批次', async () => {
    const late = deferred()
    read.mockResolvedValueOnce(single(155))
    await open()
    await click(checkbox())
    await click(checkbox())
    ordered([item(155)])
    await late(first)
    queries(null, null)
    ordered([item(155)])
    expect(desktop().textContent).not.toContain(id(101))
    expect(action(more)).toBeUndefined()
  })
})
