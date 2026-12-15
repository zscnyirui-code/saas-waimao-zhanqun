// @vitest-environment happy-dom
// D2-01：使用真实 /inquiries、桌面控件和服务端动作。会话、连接和两个仓储端口均为离线合成夹具，
// 只核实筛选和游标传递，数据库排序与归属由 #890 的迁移验收覆盖。
import { AppError } from '@platform/core'
import type { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import type { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InquiriesPage from '@/app/inquiries/page'
import { AppShell } from '@/components/app-shell'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'

type List = typeof listAssignedMemberInquiryInboxInDb
type Batch = Awaited<ReturnType<List>>
type Status = Batch['items'][number]['status']
type Original = typeof getOwnInquiryMessageInDb
const { session, connect, list, original } = vi.hoisted(() => ({
  session: vi.fn(),
  connect: vi.fn(),
  list: vi.fn<List>(),
  original: vi.fn<Original>(),
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession: session, SESSION_COOKIE: 'fixture' }))
vi.mock('@/server/db', () => ({ getDb: connect }))
vi.mock('@platform/db-repositories/inquiry-member-assigned-inbox', () => ({ listAssignedMemberInquiryInboxInDb: list }))
vi.mock('@platform/db-repositories/own-inquiry-message', () => ({ getOwnInquiryMessageInDb: original }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const db = {}
const id = (n: number) => 'd2890000-0000-4000-8000-' + String(n).padStart(12, '0')
const owner = { tenantId: id(1), userId: id(2) }
const row = (n: number, status: Status) => ({ id: id(n), status, channel: 'EMAIL', receivedAtIso: '2026-12-02T03:04:05.123Z' })
const one = (n: number, status: Status): Batch => ({ items: [row(n, status)], nextCursor: null })
const after = Buffer.from('v2:LOST|2026-12-02T03:04:05.123456Z|2026-12-02T03:04:05.123457Z|' + id(120)).toString('base64url')
const lost: Batch = { items: Array.from({ length: 20 }, (_, i) => row(101 + i, 'LOST')), nextCursor: after }
const network = vi.fn(() => {
  throw Error('Unexpected network request')
})
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  session.mockReset().mockResolvedValue(owner)
  connect.mockReset().mockResolvedValue(db)
  list.mockReset().mockRejectedValue(new Error('unexpected-read'))
  original.mockReset().mockRejectedValue(new Error('unexpected-detail'))
  vi.stubGlobal('fetch', network.mockClear())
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

function panel() {
  const el = host.querySelector<HTMLElement>('main [data-desktop-section=inquiries]')
  if (!el) throw Error('Missing D02')
  return el
}
function button(label: RegExp) {
  return Array.from(panel().querySelectorAll('button')).find((b) => label.test(b.textContent?.trim() ?? ''))
}
function mine() {
  return panel().querySelector<HTMLButtonElement>('button[role=checkbox]')
}
function segments() {
  return Array.from(panel().querySelectorAll<HTMLButtonElement>('button[data-slot=segmented-control-item]'))
}
async function click(b: HTMLButtonElement | undefined | null) {
  if (!b) throw Error('Missing button')
  expect(b.disabled).toBe(false)
  expect(b.getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => b.click())
}
async function mount() {
  const page = await InquiriesPage({ searchParams: Promise.resolve({}) })
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/inquiries')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
  expect(mine()?.getAttribute('aria-checked')).toBe('false')
  expect(host.querySelector('main [role=tablist]')).not.toBeNull()
  expect(segments()).toHaveLength(7)
  expect(connect).not.toHaveBeenCalled()
  expect(list).not.toHaveBeenCalled()
  expect(original).not.toHaveBeenCalled()
}
function call(n: number, status?: Status, cursor?: string, identity = owner) {
  expect(list).toHaveBeenCalledTimes(n)
  const args = list.mock.calls[n - 1]
  if (!args) throw Error('Missing repository call')
  expect(args).toHaveLength(4)
  expect(args[0]).toBe(db)
  expect(args.slice(1, 3)).toEqual([identity.tenantId, identity.userId])
  const options = args[3]
  expect(options?.after ?? null).toBe(cursor ?? null)
  expect(options?.status).toBe(status)
  expect(Object.keys(options ?? {}).filter((k) => k !== 'after')).toEqual(status ? ['status'] : [])
  expect(session.mock.calls.length).toBeGreaterThanOrEqual(n + 1)
  for (const internal of [identity.tenantId, identity.userId, after, 'internal-fixture']) expect(host.innerHTML).not.toContain(internal)
}
async function open() {
  await mount()
  list.mockResolvedValueOnce(one(11, 'NEW'))
  await click(mine())
  expect(mine()?.getAttribute('aria-checked')).toBe('true')
  call(1)
  expect(panel().textContent).toContain(id(11))
}
function deferred<T>() {
  let done!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    done = resolve
  })
  return { promise, finish: (value: T) => act(async () => done(value)) }
}
const more = /^下一页$|^Next page$/i
const refresh = /^刷新$|^Refresh$/i
const view = /^查看原文$|^View message$/i
const states: Status[] = ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST']

describe.each(['zh-CN', 'en'] as const)('ADM-INQ-OWN-STATUS-FILTER · %s', (lang) => {
  beforeEach(() => {
    locale = lang
  })
  const en = lang === 'en'
  const copy = getSalesDesktopCopy(lang).inquiries
  const labels: Record<Status | 'all', RegExp> = en
    ? {
        all: /^All(?: statuses)?$/i,
        NEW: /^New$/i,
        IN_PROGRESS: /^In progress$/i,
        QUOTED: /^Quoted$/i,
        NEGOTIATING: /^Negotiating$/i,
        WON: /^Won$/i,
        LOST: /^Lost$/i,
      }
    : {
        all: /^全部(?:状态)?$/,
        NEW: /^新(?:询盘)?$/,
        IN_PROGRESS: /^处理中$/,
        QUOTED: /^已报价$/,
        NEGOTIATING: /^洽谈中$/,
        WON: /^(?:已)?成交$/,
        LOST: /^(?:已)?流失$/,
      }
  function filter(key: Status | 'all') {
    const choices = segments()
    expect(choices, '本人状态分段：全部与六个非垃圾状态').toHaveLength(7)
    const found = choices.find((b) => labels[key].test(b.textContent?.trim() ?? ''))
    if (!found) throw Error('Missing localized status: ' + key)
    return found
  }
  function selected(key: Status | 'all') {
    const choice = filter(key)
    expect(segments().filter((b) => b.dataset.state === 'on')).toHaveLength(1)
    expect(choice.dataset.state).toBe('on')
    expect(choice.getAttribute('aria-checked') ?? choice.getAttribute('aria-pressed')).toBe('true')
    expect(panel().querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()
  }

  it('对照：全店垃圾选项不查本人；开启只看我的仍只传 after，导出、工作台禁用且不预取原文', async () => {
    await mount()
    const spam = segments().find((b) => b.textContent?.includes(copy.filters.spam))
    await click(spam)
    expect(spam?.getAttribute('aria-checked') ?? spam?.getAttribute('aria-pressed')).toBe('true')
    expect(list).not.toHaveBeenCalled()
    list.mockResolvedValueOnce(one(15, 'LOST'))
    await click(mine())
    call(1)
    expect(panel().querySelector('tbody')?.textContent).toContain(id(15))
    expect(panel().querySelector<HTMLButtonElement>('[data-action=open-inquiry-studio]')?.disabled).toBe(true)
    expect(Array.from(panel().querySelectorAll<HTMLButtonElement>('header button')).find((b) => b.textContent === copy.actions.exportCsv)?.disabled).toBe(true)
    await click(mine())
    expect(panel().textContent).not.toContain(id(15))
    expect(segments().some((b) => b.textContent?.includes(copy.filters.spam))).toBe(true)
    expect(original).not.toHaveBeenCalled()
  })

  it('本人七项不含垃圾，每个状态独立查首页并显示从未出现在旧页的真实摘要，再回全部', async () => {
    await open()
    selected('all')
    expect(segments().some((b) => b.textContent?.includes(copy.filters.spam))).toBe(false)
    for (const [i, status] of states.entries()) {
      list.mockResolvedValueOnce(one(30 + i, status))
      await click(filter(status))
      call(i + 2, status)
      selected(status)
      const body = panel().querySelector('tbody')
      expect(body?.querySelector('[scope=row]')?.textContent).toContain(id(30 + i))
      expect(body?.querySelector('td')?.textContent?.trim()).toMatch(labels[status])
      expect(body?.querySelector('time')?.dateTime).toBe(row(30 + i, status).receivedAtIso)
      expect(body?.textContent).toMatch(en ? /email/i : /邮件/)
      expect(body?.querySelectorAll('tr')).toHaveLength(1)
    }
    list.mockResolvedValueOnce(one(80, 'WON'))
    await click(filter('all'))
    call(8)
    selected('all')
    expect(panel().textContent).toContain(id(80))
    expect(original).not.toHaveBeenCalled()
  })

  it('同态透传 v2 原游标，次页替换首批，刷新不丢筛选、从首页重新取且不猜总量', async () => {
    await open()
    list.mockResolvedValueOnce(lost).mockResolvedValueOnce(one(121, 'LOST')).mockResolvedValueOnce({ items: [], nextCursor: null })
    await click(filter('LOST'))
    call(2, 'LOST')
    expect(panel().querySelectorAll('tbody time')).toHaveLength(20)
    expect(panel().textContent).not.toMatch(en ? /total\s*:?\s*20\b/i : /共\s*20\s*(条|封|个)/)
    await click(button(more))
    call(3, 'LOST', after)
    selected('LOST')
    expect(panel().textContent).not.toContain(id(101))
    expect(panel().textContent).toContain(id(121))
    expect(button(more)).toBeUndefined()
    await click(button(refresh))
    call(4, 'LOST')
    selected('LOST')
    expect(panel().textContent).not.toContain(id(121))
    expect(panel().querySelector('[role=status]')?.textContent).toMatch(en ? /no |nothing|none/i : /暂无|尚无|没有/)
    expect(button(more)).toBeUndefined()
  })

  it('换态立刻撤下旧摘要、续页与已展开原文；同一编号再次出现也不能复用原文', async () => {
    await open()
    const delay = deferred<Batch>()
    list.mockResolvedValueOnce(lost).mockReturnValueOnce(delay.promise)
    await click(filter('LOST'))
    original.mockResolvedValueOnce({ id: id(101), message: 'synthetic-original' })
    await click(button(view))
    expect(panel().textContent).toContain('synthetic-original')
    await click(filter('all'))
    call(3)
    expect(button(more)).toBeUndefined()
    expect(panel().textContent).not.toContain(id(101))
    expect(panel().textContent).not.toContain('synthetic-original')
    await delay.finish(one(101, 'LOST'))
    expect(panel().textContent).toContain(id(101))
    expect(panel().textContent).not.toContain('synthetic-original')
    expect(original).toHaveBeenCalledTimes(1)
  })

  it('换态可取代在途请求；同一条的旧原文、迟到列表与续页位置不覆盖新请求', async () => {
    await open()
    const detail = deferred<Awaited<ReturnType<Original>>>()
    const late = deferred<Batch>()
    original.mockReturnValueOnce(detail.promise)
    await click(button(view))
    list.mockReturnValueOnce(late.promise).mockResolvedValueOnce(one(11, 'NEW'))
    await click(filter('LOST'))
    call(2, 'LOST')
    await click(filter('NEW'))
    call(3, 'NEW')
    await late.finish(lost)
    await detail.finish({ id: id(11), message: 'stale-detail' })
    selected('NEW')
    expect(panel().textContent).toContain(id(11))
    expect(panel().textContent).not.toContain(id(101))
    expect(panel().textContent).not.toContain('stale-detail')
    expect(button(more)).toBeUndefined()
    expect(original).toHaveBeenCalledTimes(1)
  })

  it('退出重开恢复全部首页，旧筛选回包不得穿透', async () => {
    await open()
    const late = deferred<Batch>()
    list.mockReturnValueOnce(late.promise).mockResolvedValueOnce(one(98, 'WON'))
    await click(filter('LOST'))
    await click(mine())
    expect(mine()?.getAttribute('aria-checked')).toBe('false')
    await click(mine())
    call(3)
    await late.finish(lost)
    selected('all')
    expect(panel().textContent).toContain(id(98))
    expect(panel().textContent).not.toContain(id(101))
    expect(button(more)).toBeUndefined()
  })

  it('筛选和次页每次重取会话，仓储拒绝或会话失效不再显示旧数据或错误原文', async () => {
    await open()
    const current = { tenantId: id(8), userId: id(9) }
    session.mockResolvedValue(current)
    list.mockResolvedValueOnce(lost).mockRejectedValueOnce(new AppError('forbidden', 'internal-fixture'))
    await click(filter('LOST'))
    call(2, 'LOST', undefined, current)
    await click(button(more))
    call(3, 'LOST', after, current)
    expect(panel().querySelector('[role=alert]')?.textContent).toMatch(en ? /permission|access/i : /无权|权限/)
    expect(panel().textContent).not.toContain(id(101))
    expect(button(more)).toBeUndefined()
    session.mockResolvedValue(null)
    await click(button(refresh))
    expect(panel().querySelector('[role=alert]')?.textContent).toMatch(en ? /sign in|session/i : /登录/)
    expect(list).toHaveBeenCalledTimes(3)
    expect(original).not.toHaveBeenCalled()
  })
})
