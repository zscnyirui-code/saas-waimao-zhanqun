// @vitest-environment happy-dom
// C3-14：草稿文字完全相同，也不能把另一种编辑语言下生成的提议应用到当前语言。
// 同一真实 EditorClient、AiPanel 和 React 根节点；预制提议，不连接模型或保存服务。
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AiProposeResult } from '@/app/editor/actions'
import { EditorClient } from '@/app/editor/editor-client'
import { toPuckData } from '@/editor/puck-data'

const { propose, unexpected } = vi.hoisted(() => ({
  propose: vi.fn(),
  unexpected: vi.fn(() => {
    throw Error('Unexpected operation')
  }),
}))
vi.mock('@/app/editor/actions', () => ({ aiProposeAction: propose, saveDraftAction: unexpected, previewAction: unexpected, publishAction: unexpected }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
const page = (title: string) => ({
  root: { props: { title: 'Fixture' } },
  content: [
    {
      type: 'InquiryForm',
      props: {
        id: 'inquiry',
        title,
        extraFields: [],
        submitLabel: 'Send',
        consentText: 'Consent',
        successMessage: 'Done',
      },
    },
  ],
})
const original = 'Model A'
const changed = '中文提议后的标题'
const answer = (): AiProposeResult => ({
  ok: true,
  mode: 'sandbox',
  sandbox: true,
  data: toPuckData(page(changed)),
  summary: changed,
  changed: [{ id: 'inquiry', type: 'InquiryForm', label: '询价表单' }],
  removed: [],
  rootChanged: false,
})
afterEach(() => vi.unstubAllGlobals())

it.each([
  ['等待时切换', 'en', true],
  ['预览后切换', 'en', false],
  ['原语言重新渲染', 'zh-CN', false],
] as const)('%s：只允许应用本次编辑语言的提议', async (_, next, waiting) => {
  propose.mockReset()
  unexpected.mockClear()
  vi.stubGlobal('fetch', unexpected)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = async (locale: 'zh-CN' | 'en') => {
    const children = h(EditorClient, { locale, initialPage: page(original), requiredBlockIds: ['inquiry'] })
    await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
    expect(host.textContent).toContain(MESSAGES[locale].editor.mobileMode)
  }
  const button = (label: string) => Array.from(host.querySelectorAll('button')).find((el) => el.textContent === label)
  const title = () => host.querySelector<HTMLInputElement>('#f-inquiry-title')?.value
  try {
    let deliver!: (value: AiProposeResult) => void
    propose.mockReturnValueOnce(
      new Promise<AiProposeResult>((resolve) => {
        deliver = resolve
      }),
    )
    await render('zh-CN')
    const zh = MESSAGES['zh-CN'].editor
    await act(async () => button(zh.editText)?.click())
    expect(title()).toBe(original)
    const input = host.querySelector('#ai-instruction')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!input || !set) throw Error('Missing instruction')
    await act(async () => {
      set.call(input, '修改标题')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button(zh.aiSubmit)?.click())
    expect(propose.mock.calls).toEqual([[page(original), '修改标题', 'zh-CN']])
    if (!waiting) {
      await act(async () => deliver(answer()))
      expect(button(zh.aiApply)?.disabled).toBe(false)
    }
    await render(next)
    if (waiting) await act(async () => deliver(answer()))
    const apply = button(MESSAGES[next].editor.aiApply)
    if (apply) await act(async () => apply.click())
    expect(title()).toBe(next === 'zh-CN' ? changed : original)
    if (next === 'en') expect(apply?.disabled ?? true).toBe(true)
    expect(propose).toHaveBeenCalledTimes(1)
    expect(unexpected).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
