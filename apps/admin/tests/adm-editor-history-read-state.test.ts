// @vitest-environment happy-dom
// C3-08：同根真实 EditorClient 与 LifecyclePanel，使用离线合成版本、锁和异步 action。
// 只展开、收起和阅读，不调用真实服务，不保存、恢复或发布。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { versionDiffAction, versionHistoryAction } from '@/app/editor/lifecycle-actions'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn<typeof versionHistoryAction>(),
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

type HistoryResult = Awaited<ReturnType<typeof versionHistoryAction>>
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

const read = lifecycle.versionHistoryAction
const denied: HistoryResult = { ok: false, message: 'private-history-detail' }
function result(...ids: number[]): HistoryResult {
  return {
    ok: true,
    currentDraftVersion: 10,
    nextBefore: null,
    versions: ids.map((version) => ({
      version,
      authorType: 'USER',
      createdAt: '2026-01-01T00:00:00.000Z',
    })),
  }
}
const oldDiff = '页面基础设置（标题/描述）有变化'
const diffError = '页面版本不存在'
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
  read.mockResolvedValue(result(10, 9, 8))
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

  expect(compare).toHaveBeenCalledTimes(before)
}
function history() {
  const details = Array.from(panel().querySelectorAll('details')).find((d) => /版本历史|Version history/i.test(d.querySelector('summary')?.textContent ?? ''))
  if (!details) throw Error('Missing history disclosure')
  return details
}
async function reopen(pageId = first) {
  const before = read.mock.calls.length
  if (history().open)
    await act(async () => {
      history().open = false
    })
  expect(read).toHaveBeenCalledTimes(before)
  await act(async () => {
    history().open = true
  })
  expect(history().open).toBe(true)
  expect(read).toHaveBeenCalledTimes(before + 1)
  expect(read).toHaveBeenLastCalledWith(pageId)
}
function pending() {
  let resolve!: (value: HistoryResult) => void
  let reject!: (error: Error) => void
  read.mockReturnValueOnce(
    new Promise<HistoryResult>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (value: HistoryResult | Error) =>
    act(async () => {
      if (value instanceof Error) reject(value)
      else resolve(value)
    })
}
function summary() {
  return history().querySelector('summary')?.textContent ?? ''
}
function rows() {
  return Array.from(history().querySelectorAll('ol > li'), (li) => li.querySelector('span')?.textContent)
}
function unavailable() {
  expect(summary()).not.toMatch(/[(（]\s*\d+\s*[)）]/)
  expect(rows()).toEqual([])
  expect(history().textContent).not.toMatch(/对比最新|恢复此版|Diff latest|Restore|private-history-detail|offline-canary/i)
  expect(history().textContent).not.toContain(oldDiff)
  expect(history().textContent).not.toContain(diffError)
}
function loading(lang: EnabledAdminLocale = 'zh-CN') {
  unavailable()
  expect(history().textContent).toMatch(lang === 'en' ? /loading|reading/i : /读取中|正在读取|加载/)
  expect(history().querySelector('[role=alert]')).toBeNull()
}
function failed(lang: EnabledAdminLocale = 'zh-CN') {
  unavailable()
  const alert = history().querySelector('[role=alert]')?.textContent
  expect(alert).toMatch(lang === 'en' ? /unable|could(n.t| not)|failed|unavailable|cannot/i : /失败|无法|暂时|不可用/)
  expect(alert).toMatch(lang === 'en' ? /re-?open|open .*again|expand .*again/i : /重新展开|再次展开|重新打开|再次打开|收起后再展开/)
}
function listed(ids: number[], lang: EnabledAdminLocale = 'zh-CN') {
  expect(summary()).toContain(lang === 'en' ? '(' + ids.length + ')' : '（' + ids.length + '）')
  expect(rows()).toEqual(ids.map((id) => (lang === 'en' ? 'Version ' + id : '第 ' + id + ' 版')))
  expect(history().querySelector('[role=alert]')).toBeNull()
  expect(history().textContent).not.toMatch(/offline-canary|private-history-detail|loading|读取中|正在读取|加载/i)
}
async function view(lang: EnabledAdminLocale = 'zh-CN') {
  await mount(first, lang)
  expect(read.mock.calls).toEqual([[first]])
  await reopen()
  listed([10, 9, 8], lang)
}
it.each(['zh-CN', 'en'] as const)('%s：首次及展开后的真实空数组仍可报零，不添加新请求', async (lang) => {
  read.mockResolvedValue(result())
  await mount(first, lang)
  listed([], lang)
  expect(read.mock.calls).toEqual([[first]])
  await reopen()
  listed([], lang)
  expect(read.mock.calls).toEqual([[first], [first]])
})
it.each(['zh-CN', 'en'] as const)('%s：首次仍在读取时，收起的标题不把未知写成零', async (lang) => {
  const finish = pending()
  await mount(first, lang)
  expect(read.mock.calls).toEqual([[first]])
  unavailable()
  await finish(denied)
  unavailable()
  expect(read).toHaveBeenCalledTimes(1)
})
it.each(['zh-CN', 'en'] as const)('%s：初读和展开均失败，给出安全错误与重开提示；重开后恢复', async (lang) => {
  read.mockResolvedValueOnce(denied).mockRejectedValueOnce(new Error('offline-canary'))
  await mount(first, lang)
  await reopen()
  failed(lang)
  const finish = pending()
  await reopen()
  loading(lang)
  await finish(result(10, 8))
  listed([10, 8], lang)
  expect(read.mock.calls).toEqual([[first], [first], [first]])
})
it.each(['zh-CN', 'en'] as const)('%s：重新展开时旧行、比较及恢复入口立即撤下，业务拒绝时继续保持不可用', async (lang) => {
  await view(lang)
  const finish = pending()
  await reopen()
  loading(lang)
  await finish(denied)
  failed(lang)
  expect(read).toHaveBeenCalledTimes(3)
  expect(compare).not.toHaveBeenCalled()
})
it.each(['拒绝', '异常'])('先前列表成功，后续%s时不展示旧行；再次展开成功不带旧错误', async (mode) => {
  await view()
  if (mode === '拒绝') read.mockResolvedValueOnce(denied)
  else read.mockRejectedValueOnce(new Error('offline-canary'))
  await reopen()
  failed()
  await reopen()
  listed([10, 9, 8])
})
it.each(['已有差异', '比较错误', '比较仍在途'])('先前%s：重新展开历史后失败，旧比较不滞留也不因晚到复原', async (mode) => {
  await view()
  const diff = {
    ok: true as const,
    diff: {
      fromVersion: 9,
      toVersion: 10,
      locale: 'zh-CN' as const,
      addedBlocks: [],
      removedBlocks: [],
      changedBlocks: [],
      rootChanged: true,
      summaryLines: [oldDiff],
    },
  }
  let finishDiff!: () => void
  if (mode === '比较仍在途')
    compare.mockReturnValueOnce(
      new Promise((resolve) => {
        finishDiff = () => resolve(diff)
      }),
    )
  else compare.mockResolvedValueOnce(mode === '已有差异' ? diff : { ok: false, message: diffError })
  const action = Array.from(history().querySelectorAll('button')).find((b) => b.textContent === '对比最新')
  if (!action) throw Error('Missing diff control')
  await act(async () => action.click())
  expect(compare).toHaveBeenCalledWith(first, 9, 10, 'zh-CN', 'zh-CN')
  if (mode !== '比较仍在途') expect(history().textContent).toContain(mode === '已有差异' ? oldDiff : diffError)
  read.mockResolvedValueOnce(denied)
  await reopen()
  if (mode === '比较仍在途') await act(async () => finishDiff())
  failed()
  expect(compare).toHaveBeenCalledTimes(1)
})
it.each(['成功', '拒绝', '异常'])('同页先后两次展开，迟到的旧%s不能改变新列表', async (mode) => {
  await view()
  const late = pending()
  await reopen()
  read.mockResolvedValueOnce(result(10, 8))
  await reopen()
  listed([10, 8])
  await late(mode === '成功' ? result(10, 9) : mode === '拒绝' ? denied : new Error('offline-canary'))
  listed([10, 8])
  expect(read).toHaveBeenCalledTimes(4)
})
it('当前请求未完成时，早先返回的成功不能代填，后续拒绝也不能保留它', async () => {
  const firstDone = pending()
  await mount()
  const latest = pending()
  await reopen()
  await firstDone(result(10, 9))
  loading()
  await latest(denied)
  failed()
  expect(read).toHaveBeenCalledTimes(2)
})
it('先前读取比最近失败更晚完成，不能把失败冲成成功', async () => {
  await view()
  const old = pending()
  await reopen()
  read.mockResolvedValueOnce(denied)
  await reopen()
  await old(result(10, 8))
  failed()
})
it.each(['页面', '语言'])('同一根切换%s后新视图重开读取，旧结果晚到不能覆盖', async (kind) => {
  await view()
  const late = pending()
  await reopen()
  const pageId = kind === '页面' ? other : first
  const lang = kind === '语言' ? 'en' : 'zh-CN'
  read.mockResolvedValue(result(10, 8))
  await mount(pageId, lang)
  await reopen(pageId)
  listed([10, 8], lang)
  await late(result(10, 9))
  listed([10, 8], lang)
})
it.each(['页面', '语言'])('切换%s再返回原上下文，旧历史结果仍不可附着', async (kind) => {
  await view()
  const late = pending()
  await reopen()
  await mount(kind === '页面' ? other : first, kind === '语言' ? 'en' : 'zh-CN')
  read.mockResolvedValue(result(10, 8))
  await mount()
  await reopen()
  await late(result(10, 9))
  listed([10, 8])
})
it('历史查询失败和重开成功均不抹去无关的锁状态提示', async () => {
  await view()
  const notice = '编辑锁检查未完成'
  lifecycle.acquireLockAction.mockResolvedValueOnce({ ok: false, message: notice })
  const check = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '检查锁状态')
  if (!check) throw Error('Missing lock status control')
  await act(async () => check.click())
  expect(panel().textContent).toContain(notice)
  read.mockResolvedValueOnce(denied)
  await reopen()
  expect(panel().textContent).toContain(notice)
  await reopen()
  listed([10, 9, 8])
  expect(panel().textContent).toContain(notice)
})
it.each(['zh-CN', 'en'] as const)('%s：首次已拒绝，未打开前不把错误写成空列表', async (lang) => {
  read.mockResolvedValueOnce(denied)
  await mount(first, lang)
  unavailable()
  expect(read.mock.calls).toEqual([[first]])
})
it.each(['页面', '语言'])('仅切换%s尚未操作新面板，最初的迟到版本也不能串入', async (kind) => {
  const late = pending()
  await mount()
  read.mockResolvedValue(result(10, 8))
  await mount(kind === '页面' ? other : first, kind === '语言' ? 'en' : 'zh-CN')
  await late(result(10, 9))
  expect(rows()).not.toContain(kind === '页面' ? '第 9 版' : 'Version 9')
})
it('本人持锁时，加载前可用的比较和恢复操作在历史读取被拒后撤下，不以旧行继续操作', async () => {
  lifecycle.acquireLockAction.mockResolvedValueOnce({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-self',
    holderName: 'Self',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  await view()
  const controls = () =>
    Array.from(history().querySelectorAll('button')).filter((button) => !button.disabled && /^(对比最新|恢复此版)$/.test(button.textContent ?? ''))
  expect(controls().map((button) => button.textContent)).toContain('恢复此版')
  expect(controls().map((button) => button.textContent)).toContain('对比最新')
  read.mockResolvedValueOnce(denied)
  await reopen()
  expect(controls().map((button) => button.textContent)).toEqual([])
  expect(compare).not.toHaveBeenCalled()
})
