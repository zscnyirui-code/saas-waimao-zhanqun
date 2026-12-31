// @vitest-environment happy-dom
// A document that took the page's place in the preview may speak too: what it says only counts with the secret that this one
// frame was given, so it cannot pass itself off as the merchant's page. The page's own first script runs here as it does in the
// browser; the test decides when the page and the frame have loaded.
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
  const sent: unknown[] = []
  const inside = new EventTarget()
  const document = new DOMParser().parseFromString(html, 'text/html')
  const window = {
    document,
    parent: {
      postMessage: (data: unknown) => {
        // the browser hands over a copy
        mail.push(structuredClone(data))
        sent.push(structuredClone(data))
      },
    },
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
    /** all that this page has said so far */
    sent,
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

/** The words of the page that say this, as they were sent */
const saying = (sent: readonly unknown[], kind: string) => {
  const found = sent.find((data) => (data as { editorPreview?: { kind?: string } }).editorPreview?.kind === kind)
  if (!found) throw new Error(`the page has not said "${kind}"`)
  return found
}
/** The secret parts of a message: all it carries beside its kind */
function secrets(message: unknown): string[] {
  const out: string[] = []
  const walk = (value: unknown, key: string) => {
    if (value && typeof value === 'object') for (const [name, inner] of Object.entries(value)) walk(inner, name)
    else if (key !== 'kind') out.push(String(value))
  }
  walk(message, '')
  return out
}
/** The same message with every secret part changed */
const forged = (message: unknown): unknown =>
  JSON.parse(
    JSON.stringify(message, (key, value) =>
      key !== 'kind' && typeof value === 'string' ? value.replace(/[a-z0-9]/gi, (c) => (c === '0' ? '1' : '0')) : typeof value === 'number' ? value + 1 : value,
    ),
  )

const speak = (data: unknown) =>
  act(async () => {
    const event = new MessageEvent('message', { data })
    Object.defineProperty(event, 'source', { value: frame().contentWindow })
    window.dispatchEvent(event)
  })
const bare = (kind: string) => ({ editorPreview: { kind } })

/** Another document loads in the frame and says something, before or after the frame's own event */
async function otherDocument(says: readonly unknown[], first: 'the message' | 'the event') {
  if (first === 'the message') for (const data of says) await speak(data)
  await frameLoaded()
  if (first === 'the event') for (const data of says) await speak(data)
}
async function expectOwnPageBack(gone: HTMLIFrameElement) {
  await wait(5000)
  expect(frame() === gone, 'the other document was taken for the page').toBe(false)
  expect(frame().getAttribute('srcdoc')).toContain('Home')
  expect(note()).toBe(copy.outside)
}

describe('what another document says', () => {
  describe.each(['the message', 'the event'] as const)('%s first', (first) => {
    it.each([
      ['"loaded" without the secret', () => [bare('loaded')]],
      ['"ready" and "loaded" without it', () => [bare('ready'), bare('loaded')]],
      ['"loaded" many times', () => Array.from({ length: 10 }, () => bare('loaded'))],
      ['"loaded" with a wrong secret', (sent: unknown[]) => [forged(saying(sent, 'loaded'))]],
      [
        '"loaded" with an empty secret',
        () => ['', null, true, 0].map((token) => ({ token, editorPreview: { kind: 'loaded', token, secret: token, key: token, id: token, nonce: token } })),
      ],
    ])('%s: the page is drawn again', async (_name, says) => {
      const own = frame()
      const page = await startPage()
      await page.loaded(first)
      await wait(3000)
      expect(frame() === own).toBe(true)
      await otherDocument(says(page.sent), first)
      await expectOwnPageBack(own)
    })

    it('the secret of the frame before does not count in the next one', async () => {
      const own = frame()
      const page = await startPage()
      await page.loaded(first)
      await wait(3000)
      await otherDocument([], first)
      await expectOwnPageBack(own)

      const second = frame()
      await (await startPage()).loaded(first)
      await wait(3000)
      expect(frame() === second).toBe(true)
      await otherDocument([saying(page.sent, 'ready'), saying(page.sent, 'loaded')], first)
      await expectOwnPageBack(second)
    })
  })

  it('before the page has loaded: "loaded" without the secret is not the page either', async () => {
    const own = frame()
    await startPage()
    await wait(100)
    await otherDocument([bare('loaded')], 'the event')
    await expectOwnPageBack(own)
  })

  it('said in advance, while the page is still there, it does not cover a later document', async () => {
    const own = frame()
    const page = await startPage()
    await page.loaded('the event')
    for (let n = 0; n < 5; n++) await speak(bare('loaded'))
    await wait(3000)
    expect(frame() === own).toBe(true)
    await otherDocument([], 'the event')
    await expectOwnPageBack(own)
  })
})

describe('the secret', () => {
  it('goes with "ready" and "loaded", cannot be guessed, and is a new one for each frame', async () => {
    const seen: string[] = []
    for (let n = 0; n < 2; n++) {
      const own = frame()
      const page = await startPage()
      await page.loaded('the event')
      await wait(3000)
      expect(frame() === own, 'the page was not known by its own words').toBe(true)
      const [ready, loaded] = [secrets(saying(page.sent, 'ready')), secrets(saying(page.sent, 'loaded'))]
      expect(loaded).toEqual(ready)
      expect(loaded.join('').length, 'at least 16 characters').toBeGreaterThanOrEqual(16)
      seen.push(loaded.join(' '))
      await otherDocument([], 'the event')
      await wait(5000)
      expect(frame() === own).toBe(false)
    }
    expect(seen[0]).not.toBe(seen[1])
  })

  it('stays the same while the dialog is drawn again: the page is not loaded anew and is still known', async () => {
    const own = frame()
    const html = own.getAttribute('srcdoc')
    const page = await startPage()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-preview-device="phone"]')?.click())
    expect(frame() === own).toBe(true)
    // another srcdoc would load the page again and lose what was typed in it
    expect(frame().getAttribute('srcdoc') === html).toBe(true)
    await page.loaded('the event')
    await wait(5000)
    expect(frame() === own).toBe(true)
    expect(note()).toBeNull()
  })
})
