// @vitest-environment happy-dom
// ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD（UI 接线验收）：
// 核对 EditorPage 从授权页面加载结果向 EditorClient 透传所属 siteId / pageId / draftVersion，
// EditorClient 点击「发布」时携带当前页面与最新已保存 draftVersion 调用 publishReleaseAction，
// 且离线未持久化画布不会省略目标边界或回退覆盖数据库首页。

import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import type { PublishReleaseResult } from '@/app/editor/publish-action'
import { AppShell } from '@/components/app-shell'

const {
  readSession,
  getDb,
  listSitePages,
  saveDraft,
  preview,
  publish,
  publishRelease,
  acquireLock,
  renewLock,
  releaseLock,
  lockStatus,
  listPages,
  versionHistory,
} = vi.hoisted(() => ({
  readSession: vi.fn(),
  getDb: vi.fn(),
  listSitePages: vi.fn(),
  saveDraft: vi.fn(),
  preview: vi.fn(),
  publish: vi.fn(),
  publishRelease: vi.fn<(...args: unknown[]) => Promise<PublishReleaseResult>>(),
  acquireLock: vi.fn(),
  renewLock: vi.fn(),
  releaseLock: vi.fn(),
  lockStatus: vi.fn(),
  listPages: vi.fn(),
  versionHistory: vi.fn(),
}))

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/editor-lifecycle', () => ({ listSitePages }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: saveDraft, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publishRelease }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/saved-versions', () => ({ SavedVersions: () => null }))
vi.mock('@/app/editor/form-inventory', () => ({ FormInventory: () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: acquireLock,
  renewLockAction: renewLock,
  releaseLockAction: releaseLock,
  lockStatusAction: lockStatus,
  listPagesAction: listPages,
  versionHistoryAction: versionHistory,
  versionDiffAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
  deletePageAction: vi.fn(),
}))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const activeLocale: EnabledAdminLocale = 'en'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const TENANT_ID = 'c6a10000-0000-4000-8000-000000000001'
const USER_ID = 'c6a10000-0000-4000-8000-000000000011'
const SITE_ID = 'c6a10000-0000-4000-8000-000000000101'
const ABOUT_PAGE_ID = 'c6a10000-0000-4000-8000-000000000202'

function buildFixturePage(title: string): PageData {
  const formDef = coreRegistry.get('InquiryForm')
  if (!formDef) throw new Error('Missing InquiryForm block definition')
  return {
    root: { props: { title } },
    content: [{ type: 'InquiryForm', props: { ...structuredClone(formDef.defaults), id: 'form-1' } }],
  }
}

describe('ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD（UI 接线）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    display.happyDOM.setViewport({ width: 390, height: 844 })
    readSession.mockReset().mockResolvedValue({ tenantId: TENANT_ID, userId: USER_ID })
    getDb.mockReset()
    listSitePages.mockReset().mockResolvedValue([])
    saveDraft.mockReset()
    preview.mockReset()
    publish.mockReset()
    publishRelease.mockReset()
    acquireLock.mockReset().mockResolvedValue({
      ok: true,
      acquired: true,
      holderUserId: USER_ID,
      holderName: 'Owner',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    renewLock.mockReset().mockResolvedValue({ ok: true, renewed: true, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    releaseLock.mockReset().mockResolvedValue({ ok: true, released: true })
    lockStatus.mockReset().mockResolvedValue({ ok: true, status: { locked: false } })
    listPages.mockReset().mockResolvedValue({ ok: true, pages: [] })
    versionHistory.mockReset().mockResolvedValue({ ok: true, versions: [] })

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

  function findButton(label: string): HTMLButtonElement {
    const btn = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
    if (!btn) throw new Error(`Button not found: ${label}`)
    return btn
  }

  it('打开指定非首页 /editor?pageId=<about> 时携带所属 siteId、pageId 与已保存 draftVersion 发布，保存推进版本后发布同步携带新版本号', async () => {
    const aboutDoc = buildFixturePage('About Page v4')
    getDb.mockResolvedValue({
      async asTenant(_ctx: unknown, fn: (tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) {
        return fn({
          async query(sql: string) {
            if (sql.includes('FROM page')) {
              return {
                rows: [
                  {
                    id: ABOUT_PAGE_ID,
                    site_id: SITE_ID,
                    route: '/about',
                    draft_version: 4,
                    draft_data: { schemaVersion: 1, locales: { en: aboutDoc } },
                    site_settings: null,
                  },
                ],
              }
            }
            return { rows: [] }
          },
        })
      },
    })

    const element = await EditorPage({ searchParams: Promise.resolve({ pageId: ABOUT_PAGE_ID }) })
    expect(element.type).toBe(AppShell)
    const children = await AppShell(element.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children }))
    })

    publishRelease.mockResolvedValueOnce({
      ok: false,
      code: 'conflict',
      message: 'Draft was updated concurrently',
    })

    await act(async () => {
      findButton(MESSAGES.en.editor.publish).click()
    })

    expect(publishRelease).toHaveBeenCalledTimes(1)
    expect(publishRelease.mock.calls[0]?.[1]).toBe('en')
    expect(publishRelease.mock.calls[0]?.[2]).toEqual({
      siteId: SITE_ID,
      pageId: ABOUT_PAGE_ID,
      expectedDraftVersion: 4,
    })
    expect(host.querySelector('[data-publish-status="conflict"]')?.textContent).toContain('Draft was updated concurrently')

    // 显式保存将草稿版本推进到 v5 后，再次点击发布必须携带 expectedDraftVersion: 5
    saveDraft.mockResolvedValueOnce({ ok: true, draftVersion: 5 })
    await act(async () => {
      findButton(MESSAGES.en.editor.saveDraft).click()
    })

    publishRelease.mockResolvedValueOnce({
      ok: true,
      siteId: SITE_ID,
      specVersionId: 'spec-5',
      releaseId: 'rel-5',
      version: 1,
      status: 'LIVE',
      storagePrefix: 'releases/t/1/',
    })
    await act(async () => {
      findButton(MESSAGES.en.editor.publish).click()
    })

    expect(publishRelease).toHaveBeenCalledTimes(2)
    expect(publishRelease.mock.calls[1]?.[2]).toEqual({
      siteId: SITE_ID,
      pageId: ABOUT_PAGE_ID,
      expectedDraftVersion: 5,
    })
  })

  it('离线未持久化画布点击发布时显式传入空目标上下文，绝不省略第 3 参退回覆盖数据库首页', async () => {
    getDb.mockRejectedValue(new Error('offline demo'))
    const element = await EditorPage()
    expect(element.type).toBe(AppShell)
    const children = await AppShell(element.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children }))
    })

    publishRelease.mockResolvedValueOnce({
      ok: false,
      code: 'no_site',
      message: 'Offline demo canvas',
    })

    await act(async () => {
      findButton(MESSAGES.en.editor.publish).click()
    })

    expect(publishRelease).toHaveBeenCalledTimes(1)
    expect(publishRelease.mock.calls[0]?.[2]).toEqual({
      siteId: null,
      pageId: null,
      expectedDraftVersion: null,
    })
  })
})
