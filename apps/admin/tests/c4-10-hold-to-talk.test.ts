// C4-10：编辑器 AI 指令框的“按住说话”。浏览器识别本身要真机验证；这里钉住两件会让它失效的事。
import { NextIntlClientProvider } from 'next-intl'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import en from '../../../packages/i18n/messages/en.json'
import nextConfig from '../next.config'
import { AiPanel } from '../src/app/editor/ai-panel'

vi.mock('../src/app/editor/actions', () => ({ aiProposeAction: vi.fn() }))

it('the admin security headers let this origin use the microphone', async () => {
  const rules = (await nextConfig.headers?.()) ?? []
  const policy = rules.flatMap((r) => r.headers).find((h) => h.key === 'Permissions-Policy')?.value
  expect(policy).toContain('microphone=(self)')
})

it('the AI instruction box offers hold to talk', () => {
  const panel = createElement(AiPanel, { data: { content: [], root: { props: {} } }, locale: 'en', onReplace: () => {} })
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'en', messages: en } as unknown as Parameters<typeof NextIntlClientProvider>[0], panel),
  )
  expect(html).toContain('data-hold-to-talk="true"')
  expect(html).toContain('Hold to talk')
})
