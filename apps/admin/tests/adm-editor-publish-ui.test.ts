// @vitest-environment happy-dom
// P0-1 / ADM-EDITOR-PUBLISH-RELEASE：验证编辑器「发布」按钮接入 publishReleaseAction，
// 覆盖发布中、发布成功（含版本号与发布编号）、质检未通过、冲突、无站点与失败反馈（双语 zh-CN / en）。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import type { PublishReleaseResult } from '@/app/editor/publish-action'

const { save, preview, publish, publishRelease } = vi.hoisted(() => ({
  save: vi.fn(),
  preview: vi.fn(),
  publish: vi.fn(),
  publishRelease: vi.fn<(data: unknown, locale: unknown) => Promise<PublishReleaseResult>>(),
}))

vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publishRelease }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const demoPage: PageData = {
  root: { props: { title: 'Synthetic Home' } },
  content: [
    {
      type: 'InquiryForm',
      props: {
        id: 'inquiry-1',
        title: 'Get a Quote',
        extraFields: ['phone'],
        submitLabel: 'Send',
        consentText: 'Reply to this request.',
        successMessage: 'Thank you.',
      },
    },
  ],
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  save.mockReset()
  preview.mockReset()
  publish.mockReset()
  publishRelease.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(publish).not.toHaveBeenCalled()
})

async function mountEditor(locale: EnabledAdminLocale) {
  const children = h(EditorClient, {
    initialPage: demoPage,
    locale,
    requiredBlockIds: ['inquiry-1'],
  })
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], children }))
  })
}

function findButton(label: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!btn) throw new Error(`Button not found: ${label}`)
  return btn
}

it('zh-CN：点击发布展示发布中与发布成功（含版本号），不调用旧预检 publishAction', async () => {
  let resolvePublish!: (value: PublishReleaseResult) => void
  publishRelease.mockImplementation(
    () =>
      new Promise<PublishReleaseResult>((resolve) => {
        resolvePublish = resolve
      }),
  )

  await mountEditor('zh-CN')
  const publishBtn = findButton(MESSAGES['zh-CN'].editor.publish)

  await act(async () => {
    publishBtn.click()
  })

  expect(publishRelease).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('正在发布')

  await act(async () => {
    resolvePublish({
      ok: true,
      siteId: 'site-1',
      specVersionId: 'spec-2',
      releaseId: 'rel-2222',
      version: 2,
      status: 'LIVE',
      storagePrefix: 'releases/t1/editor-2/',
    })
  })

  const okBox = host.querySelector('[data-publish-status="ok"]')
  expect(okBox).not.toBeNull()
  expect(okBox?.textContent).toContain('v2')
  expect(okBox?.textContent).toContain('rel-2222')
})

it('en：质检未通过、冲突与无站点分别展示对应反馈', async () => {
  await mountEditor('en')
  const label = MESSAGES.en.editor.publish

  publishRelease.mockResolvedValueOnce({
    ok: false,
    code: 'validation_failed',
    issues: ['Missing confirmed fact f-123'],
  })
  await act(async () => {
    findButton(label).click()
  })
  const qaBox = host.querySelector('[data-publish-status="validation_failed"]')
  expect(qaBox).not.toBeNull()
  expect(qaBox?.textContent).toContain('Missing confirmed fact f-123')

  publishRelease.mockResolvedValueOnce({
    ok: false,
    code: 'conflict',
    message: 'Concurrent release in progress',
  })
  await act(async () => {
    findButton(label).click()
  })
  const conflictBox = host.querySelector('[data-publish-status="conflict"]')
  expect(conflictBox).not.toBeNull()
  expect(conflictBox?.textContent).toContain('Concurrent release in progress')

  publishRelease.mockResolvedValueOnce({
    ok: false,
    code: 'no_site',
    message: 'No site initialized',
  })
  await act(async () => {
    findButton(label).click()
  })
  const noSiteBox = host.querySelector('[data-publish-status="no_site"]')
  expect(noSiteBox).not.toBeNull()
  expect(noSiteBox?.textContent).toContain('No site initialized')
})
