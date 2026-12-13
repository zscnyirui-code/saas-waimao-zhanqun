// @vitest-environment happy-dom
// C3-14 / C4-04：实际 EditorClient 同时挂载 AiPanel 和简易编辑器，手工修改与应用走各自原生控件。
// 只用内存合成页面与预制提案，不发起任何真实模型、保存、预览、发布或外部请求。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AiProposeResult, aiProposeAction } from '@/app/editor/actions'
import { EditorClient } from '@/app/editor/editor-client'
import { toPuckData } from '@/editor/puck-data'

const { propose, save, preview, publish } = vi.hoisted(() => ({ propose: vi.fn<typeof aiProposeAction>(), save: vi.fn(), preview: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ aiProposeAction: propose, saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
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
  propose.mockReset()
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
  expect(save).not.toHaveBeenCalled()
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

const instruction = 'Change the headline to the proposed title'
const old = 'Proposal for the old draft'
const fresh = 'Proposal for the latest draft'
function proposal(title: string, changed = true): AiProposeResult {
  return {
    ok: true,
    mode: 'sandbox',
    sandbox: true,
    data: toPuckData(page(title)),
    summary: title,
    changed: changed ? [{ id: 'inquiry', type: 'InquiryForm', label: 'Inquiry form' }] : [],
    removed: [],
    rootChanged: false,
  }
}
function input() {
  const field = host.querySelector('#ai-instruction')
  if (!(field instanceof HTMLInputElement)) throw Error('Missing instruction')
  return field
}
async function prepare(locale: EnabledAdminLocale) {
  const t = await start(locale)
  const field = input()
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing input setter')
  await act(async () => {
    set.call(field, instruction)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(propose).not.toHaveBeenCalled()
  return t
}
function pending() {
  let finish!: (result: AiProposeResult) => void
  propose.mockReturnValueOnce(
    new Promise<AiProposeResult>((resolve) => {
      finish = resolve
    }),
  )
  return async () => act(async () => finish(proposal(old)))
}
it.each([
  ['zh-CN', 'pending'],
  ['zh-CN', 'review'],
  ['en', 'pending'],
  ['en', 'review'],
] as const)('%s / %s：草稿在等待中或预览后被手工改动，过时提案不能覆盖；主动重新提案才可应用', async (locale, phase) => {
  const t = await prepare(locale)
  const finish = pending()
  await click(t('aiSubmit'))
  expect(propose.mock.calls).toEqual([[page(A), instruction, locale]])
  expect(control(t('aiSubmit')).disabled).toBe(true)
  expect(host.textContent).toContain(t('aiBusy'))
  if (phase === 'review') {
    await finish()
    expect(host.textContent).toContain(old)
    expect(control(t('aiApply')).disabled).toBe(false)
  }
  await edit(B)
  if (phase === 'pending') await finish()
  const stale = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === t('aiApply'))
  if (stale) await act(async () => stale.click())
  expect(titleInput().value).toBe(B)
  expect(input().value).toBe(instruction)
  expect(stale?.disabled ?? true).toBe(true)
  const feedback = [...live('status'), ...live('alert')].join(' ')
  expect(feedback).toMatch(locale === 'en' ? /draft.*changed.*(?:new proposal|again)/i : /草稿.*(?:变|改).*重新/)
  expect(feedback).not.toContain(t('aiApplied'))
  expect(propose).toHaveBeenCalledTimes(1)
  propose.mockResolvedValueOnce(proposal(fresh))
  await click(t('aiSubmit'))
  expect(propose.mock.calls).toEqual([
    [page(A), instruction, locale],
    [page(B), instruction, locale],
  ])
  expect(host.textContent).toContain(fresh)
  expect(titleInput().value).toBe(B)
  await click(t('aiApply'))
  expect(titleInput().value).toBe(fresh)
  await click(t('aiUndo'))
  expect(titleInput().value).toBe(B)
  expect(propose).toHaveBeenCalledTimes(2)
})
it.each(['zh-CN', 'en'] as const)('%s：新提案先审阅、应用一次、可原样撤销，不提交到服务端', async (locale) => {
  const t = await prepare(locale)
  propose.mockResolvedValueOnce(proposal(fresh))
  await click(t('aiSubmit'))
  expect(titleInput().value).toBe(A)
  expect(host.textContent).toContain(t('aiValidationClean'))
  expect(host.textContent).toContain(t('aiUndoHint'))
  await click(t('aiApply'))
  expect(titleInput().value).toBe(fresh)
  expect(live('status')).toContain(t('aiApplied'))
  expect(Array.from(host.querySelectorAll('button'), (el) => el.textContent)).not.toContain(t('aiApply'))
  await click(t('aiUndo'))
  expect(titleInput().value).toBe(A)
  expect(live('status')).toContain(t('aiUndone'))
  expect(propose.mock.calls).toEqual([[page(A), instruction, locale]])
})
it('预览后恢复到完全相同的草稿，仍可显式应用；不能只靠对象引用判断过期', async () => {
  const t = await prepare('zh-CN')
  propose.mockResolvedValueOnce(proposal(fresh))
  await click(t('aiSubmit'))
  await edit(B)
  await edit(A)
  await click(t('aiApply'))
  expect(titleInput().value).toBe(fresh)
  expect(propose).toHaveBeenCalledTimes(1)
})
it('无改动时仍不可应用，丢弃不改变草稿或自动重试', async () => {
  const t = await prepare('en')
  propose.mockResolvedValueOnce(proposal(A, false))
  await click(t('aiSubmit'))
  expect(host.textContent).toContain(t('aiNoChange'))
  expect(control(t('aiApply')).disabled).toBe(true)
  await click(t('aiDiscard'))
  expect(titleInput().value).toBe(A)
  expect(propose).toHaveBeenCalledTimes(1)
})
