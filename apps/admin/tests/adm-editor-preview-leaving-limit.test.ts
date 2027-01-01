// @vitest-environment happy-dom
// A page that leaves again each time it is drawn is not drawn for ever: after two redraws in a row the dialog says so and
// offers Back, which starts over.
import { runInNewContext } from 'node:vm'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PreviewFrame, previewCopy } from '@/app/editor/preview-frame'

vi.mock('@/app/editor/preview-actions', () => ({ previewLinkAction: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** What the page in this frame says as it starts, with all that the frame gave it to say */
function firstWords(html: string): unknown[] {
  const said: unknown[] = []
  const inside = new EventTarget()
  const page = new DOMParser().parseFromString(html, 'text/html')
  const own = {
    document: page,
    parent: { postMessage: (data: unknown) => said.push(structuredClone(data)) },
    addEventListener: inside.addEventListener.bind(inside),
    scrollTo() {},
  }
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '', { window: own, document: page })
  return said
}

it('stops after two redraws in a row, and Back draws the page again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  // the test alone says when a frame has loaded
  const ours = new WeakSet<Event>()
  const dispatch = HTMLIFrameElement.prototype.dispatchEvent
  vi.spyOn(HTMLIFrameElement.prototype, 'dispatchEvent').mockImplementation(function (this: HTMLIFrameElement, event) {
    return event.type === 'load' && !ours.has(event) ? true : dispatch.call(this, event)
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const props = { zh: false, title: 'Preview', html: '<p>Home</p>', source: null, stale: false, refreshing: false, onRefresh() {}, onClose() {} }
  await act(async () => root.render(h(PreviewFrame, props)))
  const frame = () => host.querySelector('iframe')
  /** the page starts, and another document takes its place */
  const leaves = () =>
    act(async () => {
      const said = firstWords(frame()?.getAttribute('srcdoc') ?? '')
      expect(said).toMatchObject([{ editorPreview: { kind: 'ready' } }])
      for (const data of said) {
        const message = new MessageEvent('message', { data })
        Object.defineProperty(message, 'source', { value: frame()?.contentWindow })
        window.dispatchEvent(message)
      }
      const load = new Event('load')
      ours.add(load)
      frame()?.dispatchEvent(load)
      await vi.advanceTimersByTimeAsync(5000)
    })

  for (const redraw of [1, 2]) {
    const gone = frame()
    await leaves()
    expect(frame(), `redraw ${redraw}`).not.toBeNull()
    expect(frame()).not.toBe(gone)
  }
  await leaves()
  expect(frame()).toBeNull()
  expect(host.querySelector('[data-preview-note]')?.textContent).toBe(previewCopy(false).stopped)
  const back = host.querySelector<HTMLButtonElement>('[data-preview-back]')
  expect(document.activeElement).toBe(back)
  await act(async () => back?.click())
  expect(frame()?.getAttribute('srcdoc')).toContain('Home')
  expect(host.querySelector('[data-preview-note]')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
})
