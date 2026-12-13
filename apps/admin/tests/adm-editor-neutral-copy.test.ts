// @vitest-environment happy-dom
// ADM-EDITOR-NEUTRAL-COPY（P1-4）：/editor 未接站点数据时的状态文字与图片字段按钮改为面向商户的中性措辞。
// 挂载实际 EditorClient（未入库）与实际图片字段，不放假数据；只拦截服务端动作、Puck 画布与无关面板。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { makeImageField } from '@/editor/fields'

const { save, preview, publish } = vi.hoisted(() => ({ save: vi.fn(), preview: vi.fn(), publish: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const here = dirname(fileURLToPath(import.meta.url))
const adminSrc = resolve(here, '../src')

// 面向商户界面不应出现的内部/调试口吻
const FORBIDDEN = [/演示/, /本机/, /本地演示/, /\bdemo\b/i, /\bLocal demo\b/i]

const page: PageData = {
  root: { props: { title: 'Synthetic page' } },
  content: [
    {
      type: 'InquiryForm',
      props: {
        id: 'inquiry',
        title: 'Request a quote',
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
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected request')))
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
})

async function mount(locale: EnabledAdminLocale, node: ReactElement) {
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }))
  })
}

describe('P1-4 编辑器未接站点数据时的中性措辞', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    it(`${locale}：未入库编辑器顶栏显示离线草稿且明确不会保存，不出现演示字样`, async () => {
      await mount(locale, h(EditorClient, { initialPage: page, locale, requiredBlockIds: ['inquiry'] }))
      const status = host.querySelector('[data-autosave-status]')
      expect(status, '顶栏保存状态').not.toBeNull()
      const text = status?.textContent ?? ''
      if (locale === 'zh-CN') {
        expect(text).toContain('离线草稿')
        expect(text).toContain('不会保存')
      } else {
        expect(text).toMatch(/Offline draft/)
        expect(text).toMatch(/not saved/)
      }
      for (const re of FORBIDDEN) expect(text).not.toMatch(re)
    })

    it(`${locale}：图片字段的预设按钮称为示例图片，不出现演示字样`, async () => {
      const field = makeImageField(locale)
      const render = field.render as unknown as (p: Record<string, unknown>) => ReactElement
      await mount(
        locale,
        render({
          field,
          name: 'image',
          id: 'img',
          value: { assetId: '00000000-0000-4000-8000-00000000a101', alt: '' },
          onChange: () => {},
          readOnly: false,
        }),
      )
      const labels = Array.from(host.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
      expect(labels).toContain(locale === 'zh-CN' ? '使用示例图片' : 'Use example image')
      for (const label of labels) for (const re of FORBIDDEN) expect(label).not.toMatch(re)
    })
  }

  it('编辑器源码里给商户看的字符串不再含“演示”措辞', () => {
    const fields = readFileSync(resolve(adminSrc, 'editor/fields.tsx'), 'utf8')
    expect(fields).not.toMatch(/选用演示图/)
    const client = readFileSync(resolve(adminSrc, 'app/editor/editor-client.tsx'), 'utf8')
    expect(client).not.toMatch(/本地演示模式/)
    expect(client).not.toMatch(/'Local demo'/)
  })
})
