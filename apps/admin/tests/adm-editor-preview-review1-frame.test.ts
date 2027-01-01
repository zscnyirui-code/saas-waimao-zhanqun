// @vitest-environment happy-dom
// The preview's frame and time: a page that needs many seconds for its pictures stays as it is, with what was typed and the
// place it was scrolled to, and a document that took the page's place is noticed at once or later, whatever the clock says.
// The page's own first script runs here as it does in the browser; the test decides when the page and the frame have loaded.
import { runInNewContext } from 'node:vm'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PreviewLinkResult } from '@/app/editor/preview-actions'
import { PreviewFrame, previewCopy } from '@/app/editor/preview-frame'

const { previewLinkAction } = vi.hoisted(() => ({ previewLinkAction: vi.fn<(input: unknown) => Promise<PreviewLinkResult>>() }))
vi.mock('@/app/editor/preview-actions', () => ({ previewLinkAction }))

const copy = previewCopy(false)
const source = { pageId: 'c3090000-0000-4000-8000-000000000001', version: 7, locale: 'en' as const, overrides: {} }
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  vi.useFakeTimers()
  previewLinkAction.mockResolvedValue({ ok: true, html: '<html><head></head><body>Products</body></html>' })
  const dispatch = HTMLIFrameElement.prototype.dispatchEvent
  vi.spyOn(HTMLIFrameElement.prototype, 'dispatchEvent').mockImplementation(function (this: HTMLIFrameElement, event) {
    return event.type === 'load' && !ours.has(event) ? true : dispatch.call(this, event)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(PreviewFrame, {
        zh: false,
        title: 'Preview',
        html: '<html><head></head><body>Home</body></html>',
        source,
        stale: false,
        refreshing: false,
        onRefresh: () => {},
        onClose: () => {},
      }),
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const frame = () => host.querySelector('iframe') as HTMLIFrameElement
const note = () => host.querySelector('[data-preview-note]')?.textContent ?? null
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
/** The frame's own event: the test alone says when, not the window that stands in for a browser here */
const ours = new WeakSet<Event>()
const frameLoaded = () =>
  act(async () => {
    const event = new Event('load')
    ours.add(event)
    frame().dispatchEvent(event)
  })

/** Starts the page that is in the frame now: its first script runs, and speaks to the console */
async function startPage() {
  const html = frame().getAttribute('srcdoc') ?? ''
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!script) throw new Error('the page in the frame has no script of the preview')
  const from = frame().contentWindow
  const mail: unknown[] = []
  const inside = new EventTarget()
  const document = new DOMParser().parseFromString(html, 'text/html')
  const window = {
    document,
    parent: { postMessage: (data: unknown) => mail.push(data) },
    addEventListener: inside.addEventListener.bind(inside),
    removeEventListener: inside.removeEventListener.bind(inside),
    scrollTo: () => {},
  }
  const deliver = () =>
    act(async () => {
      for (const data of mail.splice(0)) {
        const event = new MessageEvent('message', { data })
        Object.defineProperty(event, 'source', { value: from })
        globalThis.window.dispatchEvent(event)
      }
    })
  runInNewContext(script, { window, document })
  await deliver()
  return {
    /** Everything of the page is there. A message and the frame's own event come in either order. */
    async loaded(first: 'the message' | 'the event') {
      inside.dispatchEvent(new Event('load'))
      if (first === 'the message') await deliver()
      await frameLoaded()
      if (first === 'the event') {
        await wait(20)
        await deliver()
      }
    },
  }
}

describe('a page that loads slowly', () => {
  it.each(
    [0, 1500, 3000, 10_000, 90_000].flatMap((ms) => [
      [ms, 'the message' as const],
      [ms, 'the event' as const],
    ]),
  )('is the same frame after %i ms, when %s comes first', async (ms, first) => {
    const own = frame()
    const page = await startPage()
    await wait(ms)
    await page.loaded(first)
    await wait(30_000)
    expect(frame() === own, 'the frame was drawn again').toBe(true)
    expect(note()).toBeNull()
  })

  it('also behind a link, and the opened page when Back shows it again', async () => {
    await (await startPage()).loaded('the event')
    const follow = () =>
      act(async () => {
        const event = new MessageEvent('message', { data: { editorPreview: { kind: 'link', href: '/products' } } })
        Object.defineProperty(event, 'source', { value: frame().contentWindow })
        window.dispatchEvent(event)
      })
    await follow()
    const slowlyAsItIs = async (words: string) => {
      const own = frame()
      expect(own.getAttribute('srcdoc')).toContain(words)
      const page = await startPage()
      await wait(4000)
      await page.loaded('the event')
      await wait(30_000)
      expect(frame() === own, `${words}: the frame was drawn again`).toBe(true)
      expect(note()).toBeNull()
    }
    await slowlyAsItIs('Products')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-preview-back]')?.click())
    await slowlyAsItIs('Home')
  })
})

describe('another document in the place of the page', () => {
  /** Drawn again with the page of the site, and the merchant is told why */
  async function expectOwnPageBack(gone: HTMLIFrameElement) {
    await wait(5000)
    expect(frame() === gone, 'the other document is still in the frame').toBe(false)
    expect(frame().getAttribute('srcdoc')).toContain('Home')
    expect(note()).toBe(copy.outside)
  }

  it.each([50, 400, 1500, 5000, 600_000])('%i ms after the page had loaded: the page is drawn again', async (ms) => {
    const own = frame()
    await (await startPage()).loaded('the event')
    await wait(ms)
    // it says nothing: it has no script of the preview
    await frameLoaded()
    await expectOwnPageBack(own)

    // the page that was drawn again is left alone, however slow, and is watched as the first one was
    const second = frame()
    const page = await startPage()
    await wait(6000)
    await page.loaded('the event')
    await wait(30_000)
    expect(frame() === second, 'the frame was drawn again although the page is its own').toBe(true)
    await frameLoaded()
    await expectOwnPageBack(second)
  })

  it.each([100, 4000])('%i ms after the page began, before it had loaded: the page is drawn again', async (ms) => {
    const own = frame()
    await startPage()
    await wait(ms)
    await frameLoaded()
    await expectOwnPageBack(own)
  })
})
