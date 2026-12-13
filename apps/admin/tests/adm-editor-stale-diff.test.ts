// @vitest-environment happy-dom
// E1 / C3-08：同一 React 根真实挂载 EditorClient + LifecyclePanel，点击历史行上的“对比最新”。
// 仅模拟本地动作、页面与编辑锁，按指定次序兑现或拒绝比较请求；不保存、恢复、发布或访问外部数据。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { versionDiffAction } from '@/app/editor/lifecycle-actions'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
    versionDiffAction: vi.fn<typeof versionDiffAction>(),
    restoreVersionAction: vi.fn(),
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    renamePageRouteAction: vi.fn(),
    deletePageAction: vi.fn(),
  },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

type Result = Awaited<ReturnType<typeof versionDiffAction>>
const first = 'c3081111-0000-4000-8000-000000000001'
const other = 'c3081111-0000-4000-8000-000000000002'
const page: PageData = {
  root: { props: { title: 'Example' } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form', title: 'Example', extraFields: [], submitLabel: 'Send', consentText: 'Reply only.', successMessage: 'Thanks.' },
    },
  ],
}
const message = '页面版本不存在'
const denied = '不能查看页面版本'
const mismatch = '修改区块：询盘表单（form）变更字段：title'
const current = '页面基础设置（标题/描述）有变化'
const english = 'Page metadata (title/description) changed'
const failure: Result = { ok: false, message }
function success(fromVersion: number, line: string, locale: EnabledAdminLocale = 'zh-CN'): Result {
  return {
    ok: true,
    diff: {
      fromVersion,
      toVersion: 10,
      locale,
      summaryLines: [line],
      addedBlocks: [],
      removedBlocks: [],
      changedBlocks: line === mismatch ? ['form'] : [],
      rootChanged: line !== mismatch,
    },
  }
}

const compare = lifecycle.versionDiffAction
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: false,
    holderUserId: 'fixture-peer',
    holderName: 'Peer',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [first, other].map((pageId, i) => ({
      pageId,
      route: i ? '/about' : '/',
      pageType: i ? 'ABOUT' : 'HOME',
      status: 'DRAFT',
      draftVersion: 10,
      locales: ['zh-CN', 'en'],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
  })
  lifecycle.versionHistoryAction.mockResolvedValue({
    ok: true,
    currentDraftVersion: 10,
    nextBefore: null,
    versions: [10, 9, 8].map((version) => ({
      version,
      authorType: 'USER',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  for (const action of [
    ...Object.values(actions),
    lifecycle.restoreVersionAction,
    lifecycle.createPageAction,
    lifecycle.duplicatePageAction,
    lifecycle.renamePageRouteAction,
    lifecycle.deletePageAction,
    network,
  ])
    expect(action).not.toHaveBeenCalled()
})
function panel() {
  const section = host.querySelector('section[aria-label="编辑器生命周期管理"],section[aria-label="Editor lifecycle"]')
  if (!section) throw Error('Missing editor lifecycle')
  return section
}
async function mount(pageId = first, locale: EnabledAdminLocale = 'zh-CN') {
  const before = compare.mock.calls.length
  const children = h(EditorClient, {
    initialPage: page,
    locale,
    requiredBlockIds: ['form'],
    persisted: { pageId, draftVersion: 10 },
    currentRoute: pageId === first ? '/' : '/about',
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const history = Array.from(panel().querySelectorAll('details')).find((d) => /版本历史|Version history/.test(d.querySelector('summary')?.textContent ?? ''))
  if (!history) throw Error('Missing history')
  if (!history.open)
    await act(async () => {
      history.open = true
    })
  expect(lifecycle.versionHistoryAction).toHaveBeenCalledWith(pageId)
  expect(compare).toHaveBeenCalledTimes(before)
}
async function select(from: number, pageId = first, locale: EnabledAdminLocale = 'zh-CN') {
  const before = compare.mock.calls.length
  const label = locale === 'en' ? 'Version ' + from : '第 ' + from + ' 版'
  const row = Array.from(panel().querySelectorAll('ol > li')).find((li) => li.querySelector('span')?.textContent === label)
  const control = Array.from(row?.querySelectorAll('button') ?? []).find((b) => /^(对比最新|Diff latest)$/.test(b.textContent ?? ''))
  if (!control) throw Error('Missing comparison for ' + label)
  expect(control.disabled).toBe(false)
  control.focus()
  expect(document.activeElement).toBe(control)
  await act(async () => control.click())
  expect(compare).toHaveBeenCalledTimes(before + 1)
  expect(compare).toHaveBeenLastCalledWith(pageId, from, 10, locale, locale)
}
function live(role: 'status' | 'alert') {
  return Array.from(panel().querySelectorAll('[role=' + role + ']'), (el) => el.textContent).join(' ')
}
function visible(from: number, line: string) {
  const title = line === english ? 'Diff v' + from + ' → v10' : '第 ' + from + ' 版 → 第 10 版'
  expect(live('status')).toContain(title)
  expect(live('status')).toContain(line)
}
function absent(...text: string[]) {
  for (const s of text) expect(panel().textContent).not.toContain(s)
}
function pending() {
  let resolve!: (result: Result) => void
  let reject!: (e: Error) => void
  compare.mockReturnValueOnce(
    new Promise<Result>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (value: Result | Error) =>
    act(async () => {
      if (value instanceof Error) reject(value)
      else resolve(value)
    })
}
it.each(['zh-CN', 'en'] as const)('%s：明确点击才请求，仍可从只读历史查看选中的服务端差异', async (locale) => {
  await mount(first, locale)
  const line = locale === 'en' ? english : current
  compare.mockResolvedValueOnce(success(8, line, locale))
  await select(8, first, locale)
  visible(8, line)
  expect(live('alert')).toBe('')
})
it('新选择等待期间立刻撤下已展示的差异，失败时只保留当前错误', async () => {
  await mount()
  compare.mockResolvedValueOnce(success(9, mismatch))
  await select(9)
  visible(9, mismatch)
  const finish = pending()
  await select(8)
  absent(mismatch, '第 9 版 → 第 10 版')
  await finish(failure)
  absent(mismatch)
  expect(live('alert')).toContain(message)
})
it.each(['业务拒绝', '请求异常'])('成功后新选择%s，不再把上一份差异并列在错误旁', async (mode) => {
  await mount()
  compare.mockResolvedValueOnce(success(9, mismatch))
  await select(9)
  visible(9, mismatch)
  if (mode === '业务拒绝') compare.mockResolvedValueOnce(failure)
  else compare.mockRejectedValueOnce(new Error('offline'))
  await select(8)
  expect(live('alert').trim()).not.toBe('')
  absent(mismatch, '第 9 版 → 第 10 版')
})
it('旧对比错误在新选择时立即消失，成功后也不恢复', async () => {
  await mount()
  compare.mockResolvedValueOnce(failure)
  await select(9)
  expect(live('alert')).toContain(message)
  const finish = pending()
  await select(8)
  absent(message)
  await finish(success(8, current))
  visible(8, current)
  absent(message)
})
it.each(['成功', '业务拒绝', '请求异常'])('先点第九版、再点第八版：旧%s晚到不能覆盖新成功或附加错误', async (kind) => {
  await mount()
  const old = pending()
  await select(9)
  compare.mockResolvedValueOnce(success(8, current))
  await select(8)
  visible(8, current)
  await old(kind === '成功' ? success(9, mismatch) : kind === '业务拒绝' ? failure : new Error('offline'))
  visible(8, current)
  absent(mismatch, message)
  expect(live('alert')).toBe('')
})
it('新请求尚未完成，旧成功先抵达也不可展示；最新拒绝是唯一反馈', async () => {
  await mount()
  const firstDone = pending()
  await select(9)
  const secondDone = pending()
  await select(8)
  await firstDone(success(9, mismatch))
  absent(mismatch)
  await secondDone({ ok: false, message: denied })
  absent(mismatch)
  expect(live('alert')).toContain(denied)
})
it('同一版本对连续明确点击两次，后一次拒绝不被较早成功冲掉', async () => {
  await mount()
  const old = pending()
  await select(9)
  compare.mockResolvedValueOnce({ ok: false, message: denied })
  await select(9)
  await old(success(9, mismatch))
  expect(live('alert')).toContain(denied)
  absent(mismatch)
})
it.each(['页面', '语言'])('同一根只切换%s：已显示的差异和比较错误都不跨上下文', async (kind) => {
  await mount()
  compare.mockResolvedValueOnce(success(9, mismatch))
  await select(9)
  visible(9, mismatch)
  const pageId = kind === '页面' ? other : first
  const locale = kind === '语言' ? 'en' : 'zh-CN'
  await mount(pageId, locale)
  absent(mismatch)
  compare.mockResolvedValueOnce(failure)
  await select(8, pageId, locale)
  expect(live('alert')).toContain(message)
  await mount()
  absent(message, mismatch)
  expect(compare).toHaveBeenCalledTimes(2)
})
it.each(['页面', '语言'])('同一根换%s再返回原上下文，旧响应仍然无效，不因相同页码、语言和版本对重新生效', async (kind) => {
  await mount()
  const old = pending()
  await select(9)
  await mount(kind === '页面' ? other : first, kind === '语言' ? 'en' : 'zh-CN')
  await mount()
  await old(success(9, mismatch))
  absent(mismatch)
  expect(compare).toHaveBeenCalledTimes(1)
})
it('新对比不抹去与其无关的生命周期提示', async () => {
  await mount()
  const notice = '编辑锁检查未完成'
  lifecycle.acquireLockAction.mockResolvedValueOnce({ ok: false, message: notice })
  const check = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '检查锁状态')
  if (!check) throw Error('Missing existing lock status control')
  await act(async () => check.click())
  expect(live('alert')).toContain(notice)
  const finish = pending()
  await select(9)
  expect(live('alert')).toContain(notice)
  await finish(success(9, mismatch))
  visible(9, mismatch)
  expect(live('alert')).toContain(notice)
})

it('比较失败后第二次立即成功，也不能留下上一条错误', async () => {
  await mount()
  compare.mockResolvedValueOnce(failure).mockResolvedValueOnce(success(8, current))
  await select(9)
  expect(live('alert')).toContain(message)
  await select(8)
  visible(8, current)
  absent(message)
})
it.each(['页面', '语言'])('在途切换%s，新选择成功后旧失败不能进入当前面板', async (kind) => {
  await mount()
  const old = pending()
  await select(9)
  const pageId = kind === '页面' ? other : first
  const locale = kind === '语言' ? 'en' : 'zh-CN'
  const line = locale === 'en' ? english : current
  await mount(pageId, locale)
  compare.mockResolvedValueOnce(success(9, line, locale))
  await select(9, pageId, locale)
  await old({ ok: false, message: denied })
  visible(9, line)
  absent(denied)
})
