// @vitest-environment happy-dom
// C3-EDITOR-LIFECYCLE-WIRE 独立验收测试（J2-03，先锁测后实现）：
// 覆盖 editor-client.tsx 挂载 2 秒防抖自动保存、他人持锁只读拦截、版本历史差异与回滚回调、
// 多页切换器与新建页联动、以及 'use client' / RSC 边界与 Figma E1 规范守卫。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  saveDraftAction: vi.fn(),
  previewAction: vi.fn(),
  publishAction: vi.fn(),
  acquireLockAction: vi.fn(),
  renewLockAction: vi.fn(),
  releaseLockAction: vi.fn(),
  lockStatusAction: vi.fn(),
  versionHistoryAction: vi.fn(),
  versionDiffAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  listPagesAction: vi.fn(),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
  deletePageAction: vi.fn(),
  lastPuckOnChange: null as ((data: Data) => void) | null,
  lastPuckData: null as Data | null,
  puckRenderCount: 0,
}))

vi.mock('@/app/editor/actions', () => ({
  saveDraftAction: (...a: unknown[]) => mocks.saveDraftAction(...a),
  previewAction: (...a: unknown[]) => mocks.previewAction(...a),
  publishAction: (...a: unknown[]) => mocks.publishAction(...a),
}))

vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: (...a: unknown[]) => mocks.acquireLockAction(...a),
  renewLockAction: (...a: unknown[]) => mocks.renewLockAction(...a),
  releaseLockAction: (...a: unknown[]) => mocks.releaseLockAction(...a),
  lockStatusAction: (...a: unknown[]) => mocks.lockStatusAction(...a),
  versionHistoryAction: (...a: unknown[]) => mocks.versionHistoryAction(...a),
  versionDiffAction: (...a: unknown[]) => mocks.versionDiffAction(...a),
  restoreVersionAction: (...a: unknown[]) => mocks.restoreVersionAction(...a),
  listPagesAction: (...a: unknown[]) => mocks.listPagesAction(...a),
  createPageAction: (...a: unknown[]) => mocks.createPageAction(...a),
  duplicatePageAction: (...a: unknown[]) => mocks.duplicatePageAction(...a),
  renamePageRouteAction: (...a: unknown[]) => mocks.renamePageRouteAction(...a),
  deletePageAction: (...a: unknown[]) => mocks.deletePageAction(...a),
}))

vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => h('div', { 'data-mock-panel': 'theme' }) }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => h('div', { 'data-mock-panel': 'ai' }) }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

vi.mock('@puckeditor/core', () => ({
  Puck: (props: { data: Data; onChange?: (d: Data) => void; renderHeaderActions?: (ctx: { state: { data: Data } }) => React.ReactNode }) => {
    mocks.puckRenderCount += 1
    mocks.lastPuckData = props.data
    mocks.lastPuckOnChange = props.onChange ?? null
    return h('div', { 'data-mock-puck': 'true' }, props.renderHeaderActions ? props.renderHeaderActions({ state: { data: props.data } }) : null)
  },
}))

import { EditorClient } from '@/app/editor/editor-client'

const PAGE_HOME = 'c3000010-0000-4000-8000-000000000001'
const PAGE_ABOUT = 'c3000010-0000-4000-8000-000000000002'
const PAGE_SOLUTIONS = 'c3000010-0000-4000-8000-000000000003'

function makePage(title: string): PageData {
  return {
    root: { props: { title: 'Acme Lighting' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'form-main',
          title,
          extraFields: ['phone'],
          submitLabel: 'Request a quote',
          consentText: 'We reply within 24 hours.',
          successMessage: 'Thank you.',
        },
      },
    ],
  }
}

let host: HTMLDivElement
let root: Root

function resetDefaultMocks() {
  mocks.saveDraftAction.mockReset().mockResolvedValue({ ok: true, draftVersion: 11 })
  mocks.previewAction.mockReset().mockResolvedValue({ ok: true, html: '<html><body>preview</body></html>' })
  mocks.publishAction.mockReset().mockResolvedValue({ ok: true })
  mocks.acquireLockAction.mockReset().mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'u-me',
    holderName: '陈经理',
    expiresAt: '2026-12-13T12:00:00.000Z',
  })
  mocks.renewLockAction.mockReset().mockResolvedValue({ ok: true, renewed: true, expiresAt: '2026-12-13T12:02:00.000Z' })
  mocks.releaseLockAction.mockReset().mockResolvedValue({ ok: true, released: true })
  mocks.lockStatusAction.mockReset().mockResolvedValue({ ok: true, status: { locked: false } })
  mocks.versionHistoryAction.mockReset().mockResolvedValue({
    ok: true,
    currentDraftVersion: 10,
    versions: [
      { version: 10, authorType: 'USER', createdAt: '2026-12-13T09:30:00.000Z' },
      { version: 9, authorType: 'AI', createdAt: '2026-12-13T09:10:00.000Z' },
    ],
    nextBefore: null,
  })
  mocks.versionDiffAction.mockReset().mockResolvedValue({
    ok: true,
    diff: {
      fromVersion: 9,
      toVersion: 10,
      locale: 'zh-CN',
      addedBlocks: [],
      removedBlocks: [],
      changedBlocks: ['form-main'],
      rootChanged: false,
      summaryLines: ['修改区块：询盘表单（form-main）变更字段：title'],
    },
  })
  mocks.restoreVersionAction.mockReset().mockResolvedValue({ ok: true, draftVersion: 11, restoredFrom: 9 })
  mocks.listPagesAction.mockReset().mockResolvedValue({
    ok: true,
    pages: [
      { pageId: PAGE_HOME, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 10, locales: ['zh-CN', 'en'], updatedAt: '2026-12-13T09:00:00.000Z' },
      { pageId: PAGE_ABOUT, route: '/about', pageType: 'ABOUT', status: 'DRAFT', draftVersion: 2, locales: ['zh-CN'], updatedAt: '2026-12-13T08:00:00.000Z' },
    ],
  })
  mocks.createPageAction.mockReset().mockResolvedValue({ ok: true, pageId: PAGE_SOLUTIONS, route: '/solutions', draftVersion: 1 })
  mocks.duplicatePageAction.mockReset().mockResolvedValue({ ok: true, pageId: PAGE_SOLUTIONS, route: '/solutions-copy', draftVersion: 1 })
  mocks.renamePageRouteAction.mockReset().mockResolvedValue({ ok: true, route: '/company', redirectsCreated: ['/zh-CN/about'] })
  mocks.deletePageAction.mockReset().mockResolvedValue({ ok: true, deleted: true })
  mocks.lastPuckOnChange = null
  mocks.lastPuckData = null
  mocks.puckRenderCount = 0
}

async function mountEditor(extraProps: Partial<Parameters<typeof EditorClient>[0]> = {}) {
  const locale = extraProps.locale ?? 'zh-CN'
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const props: Parameters<typeof EditorClient>[0] = {
    initialPage: makePage('Initial Inquiry'),
    locale,
    requiredBlockIds: ['form-main'],
    persisted: { pageId: PAGE_HOME, draftVersion: 10 },
    ...extraProps,
  }
  const children = h(EditorClient, props)
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children }))
  })
  // 让挂载后的生命周期异步副作用落定
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  return { t }
}

function findButton(pattern: RegExp): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find((b) => pattern.test(b.textContent?.trim() ?? ''))
  if (!btn) throw new Error(`Missing button matching ${pattern}`)
  return btn
}

beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 1440, height: 900 })
  resetDefaultMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('C3-EDITOR-LIFECYCLE-WIRE: 统一编辑器生命周期挂载验收', () => {
  it('1) C3-06：画布变更触发 2 秒防抖自动保存，连输重置计时并更新顶栏自动保存状态', async () => {
    vi.useFakeTimers()
    await mountEditor()

    expect(mocks.lastPuckOnChange).not.toBeNull()

    await act(async () => {
      mocks.lastPuckOnChange?.(makePage('Edit 1') as unknown as Data)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200)
    })
    expect(mocks.saveDraftAction).not.toHaveBeenCalled()
    const statusEl = host.querySelector('[data-autosave-status]')
    expect(statusEl?.getAttribute('data-autosave-status')).toBe('dirty')

    // 2 秒内再次编辑，计时器重置
    await act(async () => {
      mocks.lastPuckOnChange?.(makePage('Edit 2') as unknown as Data)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200)
    })
    expect(mocks.saveDraftAction).not.toHaveBeenCalled()

    // 补足最后 800ms，触发一次自动保存（保存最后一次内容）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800)
      await Promise.resolve()
    })

    expect(mocks.saveDraftAction).toHaveBeenCalledTimes(1)
    expect(mocks.saveDraftAction).toHaveBeenCalledWith(PAGE_HOME, 'zh-CN', 10, makePage('Edit 2'))
    const savedEl = host.querySelector('[data-autosave-status="saved"]')
    expect(savedEl).not.toBeNull()
    expect(savedEl?.textContent).toContain('已自动保存')
    expect(savedEl?.className).toContain('text-xs')
    expect(savedEl?.className).toContain('text-ink-subtle')

    // 后续编辑应基于推进后的第 11 版保存
    mocks.saveDraftAction.mockResolvedValueOnce({ ok: true, draftVersion: 12 })
    await act(async () => {
      mocks.lastPuckOnChange?.(makePage('Edit 3') as unknown as Data)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
      await Promise.resolve()
    })
    expect(mocks.saveDraftAction).toHaveBeenCalledTimes(2)
    expect(mocks.saveDraftAction).toHaveBeenLastCalledWith(PAGE_HOME, 'zh-CN', 11, makePage('Edit 3'))
  })

  it('2) C3-07：他人持锁时进入只读模式，拦截写操作与自动保存，释放后可重新获取编辑锁', async () => {
    vi.useFakeTimers()
    mocks.acquireLockAction.mockResolvedValueOnce({
      ok: true,
      acquired: false,
      holderUserId: 'u-other',
      holderName: '王总监',
      expiresAt: '2026-12-13T12:00:00.000Z',
    })

    const { t } = await mountEditor()

    const lockBanner = host.querySelector('[data-edit-lock-readonly="true"]')
    expect(lockBanner).not.toBeNull()
    expect(lockBanner?.textContent).toContain('王总监')
    expect(lockBanner?.textContent).toContain('只读')

    // 保存草稿与发布禁用，预览保持可用
    expect(findButton(new RegExp(`^${t('saveDraft')}$`)).disabled).toBe(true)
    expect(findButton(new RegExp(`^${t('publish')}$`)).disabled).toBe(true)
    expect(findButton(new RegExp(`^${t('preview')}$`)).disabled).toBe(false)

    // 尝试改动画布被拦截，且不会触发自动保存
    await act(async () => {
      mocks.lastPuckOnChange?.(makePage('Blocked Edit') as unknown as Data)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mocks.saveDraftAction).not.toHaveBeenCalled()

    // 点击“检查锁状态”重新抢锁成功后恢复可编辑状态
    mocks.acquireLockAction.mockResolvedValueOnce({
      ok: true,
      acquired: true,
      holderUserId: 'u-me',
      holderName: '陈经理',
      expiresAt: '2026-12-13T12:05:00.000Z',
    })
    const checkBtn = findButton(/检查锁状态/)
    await act(async () => {
      checkBtn.click()
      await Promise.resolve()
    })

    expect(host.querySelector('[data-edit-lock-readonly="true"]')).toBeNull()
    expect(findButton(new RegExp(`^${t('saveDraft')}$`)).disabled).toBe(false)

    // 卸载时自动释放自己持有的编辑锁
    await act(async () => {
      root.unmount()
    })
    expect(mocks.releaseLockAction).toHaveBeenCalledWith(PAGE_HOME)
  })

  it('3) C3-08：版本历史面板展开读取列表、查看人类可读差异并触发回滚回调', async () => {
    const onVersionRestored = vi.fn()
    await mountEditor({ onVersionRestored })

    expect(mocks.versionHistoryAction).toHaveBeenCalledWith(PAGE_HOME)
    expect(host.textContent).toContain('第 10 版')
    expect(host.textContent).toContain('第 9 版')

    // 查看版本差异
    const diffBtn = findButton(/^对比最新$/)
    await act(async () => {
      diffBtn.click()
      await Promise.resolve()
    })
    expect(mocks.versionDiffAction).toHaveBeenCalledWith(PAGE_HOME, 9, 10, 'zh-CN', 'zh-CN')
    expect(host.textContent).toContain('修改区块：询盘表单（form-main）变更字段：title')

    // 恢复此版并触发回滚回调
    const restoreBtn = findButton(/^恢复此版$/)
    await act(async () => {
      restoreBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.restoreVersionAction).toHaveBeenCalledWith(PAGE_HOME, 9, 10, 'zh-CN')
    expect(onVersionRestored).toHaveBeenCalledWith({ pageId: PAGE_HOME, draftVersion: 11, restoredFrom: 9 })
  })

  it('4) C3-10：顶栏多页切换器与新建页面表单完整联动', async () => {
    const onNavigatePage = vi.fn()
    await mountEditor({ onNavigatePage })

    expect(mocks.listPagesAction).toHaveBeenCalled()
    const switcher = host.querySelector<HTMLSelectElement>('select[data-page-switcher="true"]')
    expect(switcher).not.toBeNull()
    expect(switcher?.value).toBe(PAGE_HOME)
    expect(Array.from(switcher?.options ?? []).map((o) => o.value)).toEqual([PAGE_HOME, PAGE_ABOUT])

    // 顶栏多页切换触发导航回调
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      if (switcher && selectSetter) {
        selectSetter.call(switcher, PAGE_ABOUT)
        switcher.dispatchEvent(new Event('change', { bubbles: true }))
      }
      await Promise.resolve()
    })
    expect(onNavigatePage).toHaveBeenCalledWith(PAGE_ABOUT)

    // 新建页面表单提交调用 createPageAction 并切换至新页面
    mocks.listPagesAction.mockResolvedValueOnce({
      ok: true,
      pages: [
        { pageId: PAGE_HOME, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 10, locales: ['zh-CN', 'en'], updatedAt: '2026-12-13T09:00:00.000Z' },
        { pageId: PAGE_ABOUT, route: '/about', pageType: 'ABOUT', status: 'DRAFT', draftVersion: 2, locales: ['zh-CN'], updatedAt: '2026-12-13T08:00:00.000Z' },
        {
          pageId: PAGE_SOLUTIONS,
          route: '/solutions',
          pageType: 'CUSTOM',
          status: 'DRAFT',
          draftVersion: 1,
          locales: ['zh-CN'],
          updatedAt: '2026-12-13T09:40:00.000Z',
        },
      ],
    })
    const routeInput = host.querySelector<HTMLInputElement>('input[placeholder="/solutions"]')
    const titleInput = host.querySelector<HTMLInputElement>('input[placeholder*="OEM"]')
    expect(routeInput).not.toBeNull()
    expect(titleInput).not.toBeNull()

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      if (routeInput && titleInput && setter) {
        setter.call(routeInput, '/solutions')
        routeInput.dispatchEvent(new Event('input', { bubbles: true }))
        setter.call(titleInput, 'OEM 定制方案')
        titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })

    const createBtn = findButton(/^新建页面$/)
    expect(createBtn.disabled).toBe(false)
    await act(async () => {
      createBtn.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.createPageAction).toHaveBeenCalledWith({
      route: '/solutions',
      pageType: 'CUSTOM',
      locale: 'zh-CN',
      title: 'OEM 定制方案',
    })
    expect(onNavigatePage).toHaveBeenCalledWith(PAGE_SOLUTIONS)
  })

  it('5) RSC 边界与 Figma E1 静态守卫：零客户端直导服务端模块、零服务端误调 client helper', () => {
    const adminRoot = resolve(__dirname, '..')
    const clientSrc = readFileSync(resolve(adminRoot, 'src/app/editor/editor-client.tsx'), 'utf8')
    const panelSrc = readFileSync(resolve(adminRoot, 'src/app/editor/lifecycle-panel.tsx'), 'utf8')
    const pageSrc = readFileSync(resolve(adminRoot, 'src/app/editor/page.tsx'), 'utf8')

    // 客户端文件必须声明 'use client'，禁止任何非 type 的服务端模块导入
    for (const src of [clientSrc, panelSrc]) {
      expect(src.trimStart().startsWith("'use client'")).toBe(true)
      expect(src).not.toMatch(/^import\s+(?!type\b)[^;\n]*from\s+['"]@\/server\//m)
      expect(src).not.toMatch(/^import\s+(?!type\b)[^;\n]*from\s+['"]node:/m)
      expect(src).not.toMatch(/^import\s+(?!type\b)[^;\n]*from\s+['"]next\/headers['"]/m)
      expect(src).not.toMatch(/^import\s+(?!type\b)[^;\n]*from\s+['"]next-intl\/server['"]/m)
      expect(src).not.toMatch(/^import\s+(?!type\b)[^;\n]*from\s+['"]@platform\/db['"]/m)
      expect(src).not.toMatch(/<script\s+src=/i)
    }

    // 服务端入口 page.tsx 保持 RSC（非 'use client'），且支持多页 pageId 查询参数
    expect(pageSrc.trimStart().startsWith("'use client'")).toBe(false)
    expect(pageSrc).toContain('searchParams')
    expect(pageSrc).toContain('pageId')

    // editor-client.tsx 统一挂载生命周期面板、自动保存控制器、ThemePanel 与 AiPanel，并对齐 E1 工具栏语义
    expect(clientSrc).toContain('LifecyclePanel')
    expect(clientSrc).toContain('createAutosaveController')
    expect(clientSrc).toContain('ThemePanel')
    expect(clientSrc).toContain('AiPanel')
    expect(clientSrc).toContain('role="toolbar"')
    expect(clientSrc).toContain('text-ink-subtle')
  })
})
