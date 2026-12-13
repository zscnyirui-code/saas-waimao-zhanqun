// C3-EDITOR-LIFECYCLE 独立验收测试（J2-03，先锁测后实现）：
// C3-06 2 秒防抖自动保存控制器 + 生命周期 Server Actions + 独立 LifecyclePanel UI 渲染。

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockRequireSession = vi.fn()
const mockGetDb = vi.fn()
const mockAcquireEditLock = vi.fn()
const mockListSitePages = vi.fn()

vi.mock('@/server/session', () => ({ requireSession: (...a: unknown[]) => mockRequireSession(...a) }))
vi.mock('@/server/db', () => ({ getDb: (...a: unknown[]) => mockGetDb(...a) }))
vi.mock('@/server/editor-lifecycle', () => ({
  acquireEditLock: (...a: unknown[]) => mockAcquireEditLock(...a),
  renewEditLock: vi.fn(),
  releaseEditLock: vi.fn(),
  getEditLockStatus: vi.fn(),
  describeVersionDiff: vi.fn(),
  restorePageVersion: vi.fn(),
  listSitePages: (...a: unknown[]) => mockListSitePages(...a),
  createSitePage: vi.fn(),
  duplicateSitePage: vi.fn(),
  renameSitePageRoute: vi.fn(),
  deleteSitePage: vi.fn(),
}))
vi.mock('@/server/page-saved-versions', () => ({
  listSavedVersions: vi.fn(),
}))

import { acquireLockAction, listPagesAction } from '../src/app/editor/lifecycle-actions.ts'
import { LifecyclePanel } from '../src/app/editor/lifecycle-panel.tsx'
import { AUTOSAVE_DEBOUNCE_MS, type AutosaveState, createAutosaveController } from '../src/editor/autosave.ts'

describe('C3-06: 2 秒防抖自动保存控制器（createAutosaveController）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('连续输入在 2 秒内重置计时，停止输入 2 秒后只保存最后一次内容', async () => {
    expect(AUTOSAVE_DEBOUNCE_MS).toBe(2000)
    const states: AutosaveState['kind'][] = []
    const save = vi.fn(async (_payload: { title: string }, baseVersion: number) => ({ ok: true as const, draftVersion: baseVersion + 1 }))
    const ctrl = createAutosaveController<{ title: string }>({
      initialVersion: 1,
      save,
      onStateChange: (s) => states.push(s.kind),
    })

    ctrl.schedule({ title: 'edit-1' })
    await vi.advanceTimersByTimeAsync(1200)
    ctrl.schedule({ title: 'edit-2' })
    await vi.advanceTimersByTimeAsync(1200)
    expect(save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(800)
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith({ title: 'edit-2' }, 1)
    expect(ctrl.getState().kind).toBe('saved')
    expect(ctrl.getVersion()).toBe(2)
    expect(states).toContain('saving')
    expect(states.at(-1)).toBe('saved')
    ctrl.dispose()
  })

  it('保存中又有新改动：第一轮完成后自动补存最新内容，不丢编辑', async () => {
    const resolvers: ((r: { ok: true; draftVersion: number }) => void)[] = []
    const save = vi.fn(
      (_payload: { title: string }, baseVersion: number) =>
        new Promise<{ ok: true; draftVersion: number }>((resolve) => {
          if (baseVersion === 1) resolvers.push(resolve)
          else resolve({ ok: true, draftVersion: baseVersion + 1 })
        }),
    )
    const ctrl = createAutosaveController<{ title: string }>({ initialVersion: 1, save })

    ctrl.schedule({ title: 'first' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(save).toHaveBeenCalledTimes(1)

    // 第一轮尚在网络飞行中，用户又改了一次
    ctrl.schedule({ title: 'second-while-inflight' })
    resolvers[0]?.({ ok: true, draftVersion: 2 })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(2000)

    expect(save).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenLastCalledWith({ title: 'second-while-inflight' }, 2)
    expect(ctrl.getVersion()).toBe(3)
    ctrl.dispose()
  })

  it('版本冲突转入 conflict 状态并停止自动覆盖；网络异常保留待存稿供重连 flush 恢复', async () => {
    const conflictSave = vi.fn(async () => ({ ok: false as const, conflict: true as const, currentVersion: 5 }))
    const c1 = createAutosaveController<{ title: string }>({ initialVersion: 1, save: conflictSave })
    c1.schedule({ title: 'stale' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(c1.getState()).toMatchObject({ kind: 'conflict', currentVersion: 5 })
    c1.dispose()

    let online = false
    const flakySave = vi.fn(async (_p: { title: string }, baseVersion: number) => {
      if (!online) throw new Error('network offline')
      return { ok: true as const, draftVersion: baseVersion + 1 }
    })
    const c2 = createAutosaveController<{ title: string }>({ initialVersion: 1, save: flakySave })
    c2.schedule({ title: 'offline-draft' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(c2.getState().kind).toBe('error')

    // 重连后 flush 立即补存
    online = true
    await c2.flush()
    expect(c2.getState().kind).toBe('saved')
    expect(c2.getVersion()).toBe(2)
    c2.dispose()
  })
})

describe('C3-EDITOR-LIFECYCLE: Server Actions 与独立 LifecyclePanel UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireSession.mockResolvedValue({ tenantId: 't-1', userId: 'u-1' })
    mockGetDb.mockResolvedValue({ fake: true })
  })

  it('acquireLockAction 与 listPagesAction 校验会话并透传结果', async () => {
    mockAcquireEditLock.mockResolvedValue({ acquired: true, holderUserId: 'u-1', holderName: '张总', expiresAt: '2026-12-13T05:00:00.000Z' })
    const lockRes = await acquireLockAction('page-1')
    expect(lockRes).toMatchObject({ ok: true, acquired: true, holderName: '张总' })

    mockListSitePages.mockResolvedValue([
      { pageId: 'page-1', route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 2, locales: ['en', 'zh-CN'], updatedAt: '2026-12-13T04:00:00.000Z' },
    ])
    const pagesRes = await listPagesAction()
    expect(pagesRes.ok).toBe(true)
    if (pagesRes.ok) expect(pagesRes.pages).toHaveLength(1)
  })

  it('LifecyclePanel 渲染自动保存状态、他人只读编辑锁提示、版本历史回滚与多页列表', () => {
    const html = renderToStaticMarkup(
      h(LifecyclePanel, {
        locale: 'zh-CN',
        currentPageId: 'page-1',
        autosave: { kind: 'saved', version: 4, savedAt: '12:30' },
        lock: { locked: true, heldByMe: false, holderUserId: 'u-2', holderName: '李编辑', expiresAt: '2026-12-13T05:00:00.000Z' },
        pages: [
          { pageId: 'page-1', route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 4, locales: ['en', 'zh-CN'], updatedAt: '2026-12-13T04:00:00.000Z' },
          { pageId: 'page-2', route: '/about', pageType: 'ABOUT', status: 'DRAFT', draftVersion: 1, locales: ['en'], updatedAt: '2026-12-13T04:00:00.000Z' },
        ],
        versions: [
          { version: 4, authorType: 'USER', createdAt: '2026-12-13T04:30:00.000Z' },
          { version: 3, authorType: 'USER', createdAt: '2026-12-13T04:10:00.000Z' },
        ],
      }),
    )
    expect(html).toContain('已自动保存')
    expect(html).toContain('12:30')
    expect(html).toContain('李编辑')
    expect(html).toContain('只读')
    expect(html).toContain('/about')
    expect(html).toContain('第 3 版')
  })
})
