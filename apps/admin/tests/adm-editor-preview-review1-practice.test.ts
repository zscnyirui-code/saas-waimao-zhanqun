// @vitest-environment happy-dom
// The practice page, where there is no database: its preview carries all it needs as every other preview does, so the chat
// looks like a chat, opens, and says that it works on the published site. The real compiler, server action and PreviewFrame;
// the page in the frame runs its own scripts in a window that reaches no server.
import { createRequire } from 'node:module'
import type { PageData } from '@platform/sitespec'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({
  getDb: async () => {
    throw new Error('no database here')
  },
}))
const session = { tenantId: 'c3090000-0000-4000-8000-00000000000a', userId: 'c3090000-0000-4000-8000-00000000000b' }
vi.mock('@/server/session', () => ({ currentSession: async () => session, requireSession: async () => session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { PreviewFrame, previewCopy } from '@/app/editor/preview-frame'

const { Window: PageWindow } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (options: object) => Window & typeof globalThis & { happyDOM: { abort(): Promise<void> } }
}

let html: string
beforeAll(async () => {
  const page = demoHomePage('en')
  const withChat = { ...page, content: [...page.content, { type: 'ChatLauncher', props: { _v: 1, id: 'practice-chat', position: 'floating' } }] }
  const seen = await previewAction(withChat as unknown as PageData, 'en', {})
  if (!seen.ok) throw new Error(seen.message)
  html = seen.html
}, 60_000)
let clean = async () => {}
afterEach(async () => {
  await clean()
  vi.unstubAllGlobals()
})

it('carries its styles and scripts: nothing is left to load', () => {
  expect(html).toContain('data-buyer-chat-widget')
  expect(html.match(/<(?:link|script)\b[^>]*(?:href|src)="\/(?:assets|_api)\/[^>]*>/g) ?? []).toEqual([])
})

it.each([
  ['en', false],
  ['zh-CN', true],
] as const)('the chat says that it works on the published site, and sends nothing (console in %s)', async (_locale, zh) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(h(PreviewFrame, { zh, title: 'Preview', html, source: null, stale: false, refreshing: false, onRefresh: () => {}, onClose: () => {} })),
  )
  const frame = host.querySelector('iframe') as HTMLIFrameElement
  const page = new PageWindow({
    url: 'about:srcdoc',
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
      navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true, disableFallbackToSetURL: true },
    },
  })
  clean = async () => {
    await act(async () => root.unmount())
    host.remove()
    await page.happyDOM.abort()
  }
  const requests: string[] = []
  const mail: unknown[] = []
  Object.defineProperty(page, 'fetch', {
    value: (input: unknown) => {
      requests.push(String(input))
      return Promise.reject(new TypeError('Failed to fetch'))
    },
  })
  Object.defineProperty(page, 'parent', { value: { postMessage: (data: unknown) => mail.push(data) } })
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 50))
      for (const data of mail.splice(0)) {
        const event = new MessageEvent('message', { data })
        Object.defineProperty(event, 'source', { value: frame.contentWindow })
        window.dispatchEvent(event)
      }
    })
  page.document.write(frame.getAttribute('srcdoc') ?? '')
  page.document.close()
  await settle()

  const find = (selector: string) => {
    const found = page.document.querySelector(selector)
    if (!found) throw new Error(`the page has no ${selector}`)
    return found as unknown as HTMLElement
  }
  // the chat's own script answers this button
  find('.buyer-chat-fab').click()
  await settle()
  expect(find('#buyer-chat-dialog').hasAttribute('open'), 'the chat opens').toBe(true)
  ;(find('[data-chat-input]') as HTMLInputElement).value = 'Do you ship to Oslo?'
  find('[data-chat-send]').click()
  await settle()
  expect(host.querySelector('[data-preview-note]')?.textContent).toBe(previewCopy(zh).chat)
  expect(find('[data-chat-status]').textContent).toMatch(/chat works on your published site.*nothing was sent/i)
  expect(find('#buyer-chat-dialog').textContent).not.toContain('Network error')
  expect(requests).toEqual([])
})
