// @vitest-environment happy-dom
// Batch 28: deleting a page in the editor asks first and says when the public site changes.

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

beforeEach(() => {
  resetDefaultMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const button = (text: string, scope: ParentNode = document) =>
  Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

describe('editor page deletion', () => {
  it.each([
    ['en', 'Delete', 'Delete this page?', 'at your next publish', 'Delete page'],
    ['zh-CN', '删除', '删除这个页面？', '下次发布后', '删除页面'],
  ] as const)('asks before deleting (%s)', async (locale, trigger, title, when, confirm) => {
    await mountEditor({ locale })
    const dialog = () => Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog')).find((d) => d.textContent?.includes(title))

    await act(async () => button(trigger)?.click())
    expect(dialog()?.textContent).toContain(when)
    expect(dialog()?.textContent).toContain('/about')
    expect(mocks.deletePageAction).not.toHaveBeenCalled()

    await act(async () => dialog()?.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.click())
    expect(mocks.deletePageAction).not.toHaveBeenCalled()

    await act(async () => button(trigger)?.click())
    expect(dialog()?.querySelector('[data-action="confirm"]')?.textContent).toBe(confirm)
    await act(async () => dialog()?.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.click())
    expect(mocks.deletePageAction).toHaveBeenCalledExactlyOnceWith(PAGE_ABOUT)
  })
})
