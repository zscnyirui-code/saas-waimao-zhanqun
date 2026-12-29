// @vitest-environment happy-dom
// Batch 47: on a site with a right-to-left language, a chat message with an Arabic or Hebrew letter runs right to left,
// also when it starts with a Latin word ("CE ..."). Checked in the widget script itself.
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { getBuyerChatWidgetAssets, renderBuyerChatWidgetHtml } from '../src/buyer-chat-widget.ts'
import { compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'
import { site } from './b46-rtl-site.ts'

const MESSAGES = ['CE معتمدة، الحد الأدنى 500 قطعة', 'CE מאושר', 'CE certified, MOQ 500', '500 ٥٠٠']

const bubbles = async (js: string) => {
  vi.stubGlobal('fetch', async () => Response.json({ messages: MESSAGES.map((text, id) => ({ id, from: 'team', text })) }))
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('buyer-chat-key', 'chat-returning-visitor')
  document.body.innerHTML = renderBuyerChatWidgetHtml({ locale: 'ar' })
  runInNewContext(js, { document, window, fetch, localStorage, sessionStorage, HTMLButtonElement, HTMLDialogElement, Uint32Array, console })
  const found = () => [...document.querySelectorAll('[data-chat-messages] .buyer-chat-msg')].filter((p) => MESSAGES.includes(p.textContent ?? ''))
  await vi.waitFor(() => expect(found()).toHaveLength(MESSAGES.length))
  return found().map((p) => p.getAttribute('dir'))
}

it('sets the direction of each bubble from its letters, only in the script of a right-to-left site', async () => {
  const registry = createStaticSiteRenderer().fullBlockRegistry
  const script = (locales: ('en' | 'ar')[]) => {
    const files = compileStaticSiteRelease({ ...site(locales), enableStorefrontChat: true }, registry).files
    const [path, file] = Object.entries(files).find(([name]) => /buyer-chat-widget\..*\.js$/.test(name)) ?? []
    return {
      path,
      js: file?.content ?? '',
      css: Object.entries(files)
        .filter(([name]) => name.endsWith('.css'))
        .map(([, f]) => f.content)
        .join('\n'),
    }
  }
  const rtl = script(['en', 'ar'])
  const ltr = script(['en'])
  // other sites keep the script they had
  expect(ltr.js).toBe(getBuyerChatWidgetAssets().jsContent)
  expect(ltr.js).not.toContain('"dir"')
  expect(rtl.path).not.toBe(ltr.path)
  // a stylesheet rule taking the direction from the first letter would override the attribute
  expect(rtl.css).not.toContain('.buyer-chat-msg { unicode-bidi')
  expect(await bubbles(rtl.js)).toEqual(['rtl', 'rtl', 'ltr', 'ltr'])
  vi.unstubAllGlobals()
})
