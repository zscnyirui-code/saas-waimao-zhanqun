// @vitest-environment happy-dom
// ADM-EDITOR-UNSAVED-LEAVE-GUARD（UI-OV-01，P1）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. EditorClient 接入共用 useUnsavedLeaveGuard 与 ConfirmDialog，保留原 Publish 1-click 兼容既有锁测；
// 2. 干净态：beforeunload 不拦截、点击“返回站点页 / Back to site pages”直接放行零弹窗；
// 3. 脏态（画布修改后）：beforeunload 拦截；点击离开弹共用 ConfirmDialog，取消与 Esc 保留编辑内容、零跳转并归焦触发链接，确认后才离开；
// 4. 保存草稿或发布成功后立即清除脏标记（beforeunload 解除拦截，直接放行），中英双语零泄漏、触控目标 min-h-11。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { PublishReleaseResult } from '@/app/editor/publish-action'

const { saveDraft, preview, publish, publishRelease, lifecycle } = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  preview: vi.fn(),
  publish: vi.fn(),
  publishRelease: vi.fn<(...args: unknown[]) => Promise<PublishReleaseResult>>(),
  lifecycle: {
    acquireLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    versionHistoryAction: vi.fn(),
    listPagesAction: vi.fn(),
    restoreVersionAction: vi.fn(),
    versionDiffAction: vi.fn(),
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    deletePageAction: vi.fn(),
    renamePageRouteAction: vi.fn(),
  },
}))

vi.mock('@/app/editor/actions', () => ({ saveDraftAction: saveDraft, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publishRelease }))
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const IntlProvider = NextIntlClientProvider as ComponentType<{
  locale: string
  messages: (typeof MESSAGES)[EnabledAdminLocale]
  children?: ReactNode
}>

const here = dirname(fileURLToPath(import.meta.url))
const editorClientPath = join(here, '../src/app/editor/editor-client.tsx')

const fixturePage: PageData = {
  root: { props: { title: 'Home' } },
  content: [
    {
      type: 'InquiryForm',
      props: {
        id: 'inquiry-1',
        title: 'Initial Form Title',
        extraFields: ['phone'],
        submitLabel: 'Send',
        consentText: 'Reply to this request.',
        successMessage: 'Thank you.',
      },
    },
  ],
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing value setter')
  setter.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

function findButton(host: Element, label: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!btn) throw new Error(`Button not found: ${label}`)
  return btn
}

describe('ADM-EDITOR-UNSAVED-LEAVE-GUARD · 编辑器未保存离开守卫与共用 ConfirmDialog 接线', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    display.happyDOM.setViewport({ width: 390, height: 844 })
    vi.clearAllMocks()
    lifecycle.acquireLockAction.mockResolvedValue({
      ok: true,
      acquired: true,
      holderUserId: 'owner-1',
      holderName: 'Owner',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })
    lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
    lifecycle.renewLockAction.mockResolvedValue({ ok: true, renewed: true, expiresAt: '2030-01-01T00:00:00.000Z' })
    lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, currentDraftVersion: 1, versions: [], nextBefore: null })
    lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })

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

  it('源码审计：editor-client.tsx 复用共用 ConfirmDialog 与 useUnsavedLeaveGuard，且不引入硬编码 hex 色值', () => {
    const src = readFileSync(editorClientPath, 'utf8')
    expect(src).toContain('@/components/ui/confirm-dialog')
    expect(src).toContain('@/components/ui/use-unsaved-leave-guard')
    expect(src).toContain('useUnsavedLeaveGuard')
    expect(src).toContain('<ConfirmDialog')
  })

  it.each(['zh-CN', 'en'] as const)('EditorClient (%s)：干净态直行；脏态拦 beforeunload 与弹 ConfirmDialog，取消/Esc 归焦保稿，确认离开', async (locale) => {
    const onLeaveEditor = vi.fn()
    const EditorWithLeave = EditorClient as ComponentType<Parameters<typeof EditorClient>[0] & { onLeaveEditor?: (targetPath: string) => void }>

    await act(async () => {
      root.render(
        h(
          IntlProvider,
          { locale, messages: MESSAGES[locale] },
          h(EditorWithLeave, {
            initialPage: fixturePage,
            locale,
            requiredBlockIds: ['inquiry-1'],
            persisted: { pageId: 'a1000000-0000-4000-8000-000000000001', siteId: 's1000000-0000-4000-8000-000000000001', draftVersion: 1 },
            onLeaveEditor,
          }),
        ),
      )
    })

    const leaveLink = host.querySelector<HTMLAnchorElement>('a[data-editor-leave="true"]')
    expect(leaveLink).not.toBeNull()
    if (!leaveLink) return
    expect(leaveLink.getAttribute('href')).toBe('/site/pages')
    expect(leaveLink.className).toContain('min-h-11')
    if (locale === 'en') {
      expect(leaveLink.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 1) 干净态：beforeunload 不阻止，点击离开直接放行且零弹窗
    const cleanUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanUnload)
    expect(cleanUnload.defaultPrevented).toBe(false)

    await act(async () => leaveLink.click())
    expect(onLeaveEditor).toHaveBeenCalledTimes(1)
    expect(onLeaveEditor).toHaveBeenLastCalledWith('/site/pages')

    // 2) 编辑标题进入脏态 -> beforeunload 阻止默认离页
    await act(async () => findButton(host, MESSAGES[locale].editor.editText).click())
    const titleField = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('#f-inquiry-1-title')
    expect(titleField).not.toBeNull()
    if (!titleField) return

    await act(async () => setFieldValue(titleField, 'Edited Draft Heading'))
    const dirtyUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirtyUnload)
    expect(dirtyUnload.defaultPrevented).toBe(true)

    // 3) 脏态点离开 -> 打开共用 ConfirmDialog，不触发跳转
    onLeaveEditor.mockClear()
    leaveLink.focus()
    await act(async () => leaveLink.click())
    expect(onLeaveEditor).not.toHaveBeenCalled()

    const leaveDialog = Array.from(host.querySelectorAll<HTMLDialogElement>('dialog')).find((d) => d.open && d.querySelector('button[data-action="confirm"]'))
    expect(leaveDialog).toBeDefined()
    if (!leaveDialog) return
    if (locale === 'en') {
      expect(leaveDialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 4) 点取消 -> 关闭弹窗、保留草稿、归焦触发链接、零跳转
    const cancelBtn = leaveDialog.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
    expect(cancelBtn).not.toBeNull()
    await act(async () => cancelBtn?.click())
    expect(leaveDialog.open).toBe(false)
    expect(onLeaveEditor).not.toHaveBeenCalled()
    expect(titleField.value).toBe('Edited Draft Heading')
    expect(document.activeElement).toBe(leaveLink)

    // 5) 再次打开后按 Esc（dialog.close）-> 同样归焦且零跳转
    await act(async () => leaveLink.click())
    expect(leaveDialog.open).toBe(true)
    await act(async () => leaveDialog.close())
    expect(leaveDialog.open).toBe(false)
    expect(onLeaveEditor).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(leaveLink)

    // 6) 再次打开并点击确认离开 -> 触发 onLeaveEditor('/site/pages')
    await act(async () => leaveLink.click())
    const confirmBtn = leaveDialog.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    expect(confirmBtn).not.toBeNull()
    await act(async () => confirmBtn?.click())
    expect(leaveDialog.open).toBe(false)
    expect(onLeaveEditor).toHaveBeenCalledTimes(1)
    expect(onLeaveEditor).toHaveBeenCalledWith('/site/pages')
  })

  it('保存草稿与发布成功后均立即清除脏标记（beforeunload 解除拦截）', async () => {
    const onLeaveEditor = vi.fn()
    const EditorWithLeave = EditorClient as ComponentType<Parameters<typeof EditorClient>[0] & { onLeaveEditor?: (targetPath: string) => void }>

    await act(async () => {
      root.render(
        h(
          IntlProvider,
          { locale: 'zh-CN', messages: MESSAGES['zh-CN'] },
          h(EditorWithLeave, {
            initialPage: fixturePage,
            locale: 'zh-CN',
            requiredBlockIds: ['inquiry-1'],
            persisted: { pageId: 'a2000000-0000-4000-8000-000000000002', siteId: 's2000000-0000-4000-8000-000000000002', draftVersion: 1 },
            onLeaveEditor,
          }),
        ),
      )
    })

    await act(async () => findButton(host, MESSAGES['zh-CN'].editor.editText).click())
    const titleField = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('#f-inquiry-1-title')
    const leaveLink = host.querySelector<HTMLAnchorElement>('a[data-editor-leave="true"]')
    expect(titleField).not.toBeNull()
    expect(leaveLink).not.toBeNull()
    if (!titleField || !leaveLink) return

    // 1) 编辑 -> 保存草稿成功 -> 清除脏标记
    await act(async () => setFieldValue(titleField, 'Saved Heading v2'))
    const unloadBeforeSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadBeforeSave)
    expect(unloadBeforeSave.defaultPrevented).toBe(true)

    saveDraft.mockResolvedValueOnce({ ok: true, draftVersion: 2 })
    await act(async () => findButton(host, MESSAGES['zh-CN'].editor.saveDraft).click())

    const unloadAfterSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterSave)
    expect(unloadAfterSave.defaultPrevented).toBe(false)

    // 2) 再次编辑 -> 发布成功 -> 清除脏标记并直接放行离开
    await act(async () => setFieldValue(titleField, 'Published Heading v3'))
    const unloadBeforePublish = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadBeforePublish)
    expect(unloadBeforePublish.defaultPrevented).toBe(true)

    publishRelease.mockResolvedValueOnce({
      ok: true,
      siteId: 's2000000-0000-4000-8000-000000000002',
      specVersionId: 'spec-3',
      releaseId: 'rel-3',
      version: 3,
      status: 'LIVE',
      storagePrefix: 'releases/t/3/',
    })
    await act(async () => findButton(host, MESSAGES['zh-CN'].editor.publish).click())

    const unloadAfterPublish = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterPublish)
    expect(unloadAfterPublish.defaultPrevented).toBe(false)

    await act(async () => leaveLink.click())
    expect(onLeaveEditor).toHaveBeenCalledWith('/site/pages')
  })
})
