// @vitest-environment happy-dom
// C3-06：只验现有手动保存的反馈和版本承接，不将其当作自动保存。
// 挂载实际 EditorClient + SimpleMode，通过标题输入框改合成草稿；仅拦截动作、网络及无关面板。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SaveActionResult, saveDraftAction } from '@/app/editor/actions'
import { EditorClient } from '@/app/editor/editor-client'

const { save, preview, publish } = vi.hoisted(() => ({ save: vi.fn<typeof saveDraftAction>(), preview: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const pageId = 'aabbccdd-1010-4020-8030-abcdef012345'
const A = 'A · First heading'
const B = 'B · Later heading'
function page(title: string): PageData {
  return {
    root: { props: { title: 'Synthetic page' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'inquiry',
          title,
          extraFields: ['phone'],
          submitLabel: 'Request a quote',
          consentText: 'Reply to this request.',
          successMessage: 'Thank you.',
        },
      },
    ],
  }
}
let host: HTMLDivElement
let root: Root
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  save.mockReset()
  preview.mockReset()
  publish.mockReset()
  network.mockReset().mockRejectedValue(new Error('Unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(preview).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
})

function control(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!button) throw Error('Missing button: ' + label)
  return button
}
async function click(label: string) {
  const button = control(label)
  expect(button.disabled).toBe(false)
  button.focus()
  expect(document.activeElement).toBe(button)
  await act(async () => button.click())
}
function titleInput() {
  const field = host.querySelector('#f-inquiry-title')
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw Error('Missing editable form title')
  return field
}
async function edit(title: string) {
  const field = titleInput()
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw Error('Missing native setter')
  expect(field.disabled || field.readOnly).toBe(false)
  await act(async () => {
    set.call(field, title)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(titleInput().value).toBe(title)
}
async function start(locale: EnabledAdminLocale) {
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const children = h(EditorClient, { locale, initialPage: page('Original'), requiredBlockIds: ['inquiry'], persisted: { pageId, draftVersion: 17 } })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  expect(host.textContent).toContain(t('mobileMode'))
  await click(t('editText'))
  expect(titleInput().value).toBe('Original')
  await edit(A)
  expect(save).not.toHaveBeenCalled()
  return t
}
function live(role: 'alert' | 'status') {
  return Array.from(host.querySelectorAll('[role=' + role + ']'), (el) => el.textContent)
}
function pending() {
  let resolve!: (value: SaveActionResult) => void
  let reject!: (error: Error) => void
  save.mockReturnValueOnce(
    new Promise<SaveActionResult>((ok, fail) => {
      resolve = ok
      reject = fail
    }),
  )
  return async (result: SaveActionResult | Error) =>
    act(async () => {
      if (result instanceof Error) reject(result)
      else resolve(result)
    })
}

it.each(['zh-CN', 'en'] as const)('%s：先保存 A，再编辑 B，旧成功不表示 B 已保存', async (locale) => {
  const t = await start(locale)
  save.mockResolvedValueOnce({ ok: true, draftVersion: 18 })
  await click(t('saveDraft'))
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
  expect(live('status')).toContain(t('saved', { version: 18 }))
  await edit(B)
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
  expect(host.textContent).not.toContain(t('saved', { version: 18 }))
})
it.each(['zh-CN', 'en'] as const)('%s：保存 A 中改成 B；迟到成功只推进基线，不覆盖 B 或替它报成功', async (locale) => {
  const t = await start(locale)
  const finish = pending()
  await click(t('saveDraft'))
  expect(control(t('saveDraft')).disabled).toBe(true)
  expect(live('status')).toContain(t('saveBusy'))
  await edit(B)
  await finish({ ok: true, draftVersion: 18 })
  expect(titleInput().value).toBe(B)
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
  expect(host.textContent).not.toContain(t('saved', { version: 18 }))
  save.mockResolvedValueOnce({ ok: true, draftVersion: 19 })
  await click(t('saveDraft'))
  expect(save.mock.calls).toEqual([
    [pageId, locale, 17, page(A)],
    [pageId, locale, 18, page(B)],
  ])
  expect(live('status')).toContain(t('saved', { version: 19 }))
  expect(titleInput().value).toBe(B)
})
it.each(['conflict', 'issues', 'timeout'] as const)('保存中继续编辑遭遇 %s 仍保留反馈和新内容，不报成功或自动重试', async (kind) => {
  const locale = kind === 'conflict' ? 'en' : 'zh-CN'
  const t = await start(locale)
  const finish = pending()
  await click(t('saveDraft'))
  await edit(B)
  if (kind === 'conflict') await finish({ ok: false, conflict: true, currentVersion: 22 })
  else if (kind === 'issues') await finish({ ok: false, issues: ['fixture validation'] })
  else await finish(new Error('fixture timeout'))
  const alert =
    kind === 'conflict' ? t('saveConflict', { version: 22 }) : t('saveFailed', { message: kind === 'issues' ? 'fixture validation' : 'Error: fixture timeout' })
  expect(live('alert')).toContain(alert)
  expect(live('status')).not.toContain(t('saveBusy'))
  expect(host.textContent).not.toContain(t('saved', { version: 18 }))
  expect(titleInput().value).toBe(B)
  expect(save.mock.calls).toEqual([[pageId, locale, 17, page(A)]])
})
