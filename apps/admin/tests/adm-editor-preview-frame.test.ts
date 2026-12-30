// @vitest-environment happy-dom
// The previewed page inside the dialog: links open their page in the preview, with a way back; what only the published site
// can do is said; nothing takes the frame to the console.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PreviewLinkResult } from '@/app/editor/preview-actions'
import { PreviewFrame, type PreviewFrameProps, previewCopy } from '@/app/editor/preview-frame'
import { placeOf, readPreviewMessage, withPreviewBridge } from '@/editor/preview-bridge'

const { previewLinkAction } = vi.hoisted(() => ({ previewLinkAction: vi.fn<(input: unknown) => Promise<PreviewLinkResult>>() }))
vi.mock('@/app/editor/preview-actions', () => ({ previewLinkAction }))

const copy = previewCopy(false)
const source = { pageId: 'c3090000-0000-4000-8000-000000000001', version: 7, locale: 'en' as const, overrides: {} }
let host: HTMLDivElement
let root: Root
const onClose = vi.fn()
const onRefresh = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const render = (props: Partial<PreviewFrameProps> = {}) =>
  act(async () =>
    root.render(
      h(PreviewFrame, {
        zh: false,
        title: 'Preview',
        html: '<html><head></head><body>Home</body></html>',
        source,
        stale: false,
        refreshing: false,
        onRefresh,
        onClose,
        ...props,
      }),
    ),
  )
const frame = () => host.querySelector('iframe') as HTMLIFrameElement
const said = (editorPreview: unknown, from: unknown = frame().contentWindow) =>
  act(async () => {
    const event = new MessageEvent('message', { data: { editorPreview } })
    Object.defineProperty(event, 'source', { value: from })
    window.dispatchEvent(event)
  })
const note = () => host.querySelector('[data-preview-note]')?.textContent
const back = () => host.querySelector<HTMLButtonElement>('[data-preview-back]')

it('names the saved version and keeps the page away from the console', async () => {
  await render()
  expect(host.querySelector('[data-preview-version]')?.textContent).toBe(copy.version.replace('{version}', '7'))
  expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
  expect(back()).toBeNull()
})

it('opens the page behind a link in the preview, at its place, and goes back', async () => {
  previewLinkAction.mockResolvedValue({ ok: true, html: '<html><head></head><body>Products</body></html>' })
  await render()
  await said({ kind: 'link', href: '/products?from=home#lamps' })
  expect(previewLinkAction.mock.calls).toEqual([[{ ...source, address: '/products' }]])
  expect(frame().getAttribute('srcdoc')).toContain('Products')
  expect(frame().getAttribute('srcdoc')).toContain('("#lamps")</script>')
  await act(async () => back()?.click())
  expect(frame().getAttribute('srcdoc')).toContain('Home')
  expect(back()).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
})

it('says why a link or a form does nothing here', async () => {
  await render()
  for (const href of ['https://example.com/', 'mailto:a@example.com', '//example.com/x', 'tel:+1', '/_api/report', 'javascript:alert(1)']) {
    await said({ kind: 'link', href })
    expect(note(), href).toBe(copy.outside)
  }
  await said({ kind: 'form' })
  expect(note()).toBe(copy.form)
  expect(previewLinkAction).not.toHaveBeenCalled()
  previewLinkAction
    .mockResolvedValueOnce({ ok: false, reason: 'no_page' })
    .mockResolvedValueOnce({ ok: false, reason: 'failed' })
    .mockRejectedValueOnce(new Error('offline'))
  for (const text of [copy.noPage, copy.linkFailed, copy.linkFailed]) {
    await said({ kind: 'link', href: '/gone' })
    expect(note()).toBe(text)
  }
  expect(frame().getAttribute('srcdoc')).toContain('Home')
  await render({ source: null })
  await said({ kind: 'link', href: '/products' })
  expect(note()).toBe(copy.practiceLink)
})

it('of two clicks shows the last one, and none after Back', async () => {
  const waiting: ((r: PreviewLinkResult) => void)[] = []
  previewLinkAction.mockImplementation(() => new Promise((done) => waiting.push(done)))
  await render()
  await said({ kind: 'link', href: '/a' })
  await said({ kind: 'link', href: '/b' })
  await act(async () => waiting[1]?.({ ok: true, html: '<head></head>Page B' }))
  await act(async () => waiting[0]?.({ ok: true, html: '<head></head>Page A' }))
  expect(frame().getAttribute('srcdoc')).toContain('Page B')
  await said({ kind: 'link', href: '/c' })
  await act(async () => back()?.click())
  await act(async () => waiting[2]?.({ ok: true, html: '<head></head>Page C' }))
  expect(frame().getAttribute('srcdoc')).toContain('Home')
})

it('hears only its own frame, and Escape in the page closes the dialog', async () => {
  await render()
  await said({ kind: 'close' }, window)
  await said({ kind: 'link', href: '/x' }, {})
  expect(onClose).not.toHaveBeenCalled()
  expect(previewLinkAction).not.toHaveBeenCalled()
  await said({ kind: 'close' })
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(readPreviewMessage(new MessageEvent('message', { data: null }), null)).toBeNull()
})

it('draws the page again when something took the frame elsewhere', async () => {
  vi.useFakeTimers()
  try {
    await render()
    const load = async (ms: number) => {
      await act(async () => vi.advanceTimersByTimeAsync(ms))
      await act(async () => frame().dispatchEvent(new Event('load')))
      await act(async () => vi.advanceTimersByTimeAsync(1000))
    }
    const own = frame()
    await said({ kind: 'ready' })
    await load(0)
    expect(frame()).toBe(own)
    await load(5000)
    expect(frame()).not.toBe(own)
    expect(frame().getAttribute('srcdoc')).toContain('Home')
    expect(note()).toBe(copy.outside)
  } finally {
    vi.useRealTimers()
  }
})

it('offers to update a preview that is older than the page', async () => {
  await render({ stale: true })
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === copy.refresh)
  expect(host.querySelector('[data-preview-stale]')?.textContent).toContain(copy.changed.replace('{version}', '7'))
  await act(async () => button?.click())
  expect(onRefresh).toHaveBeenCalledTimes(1)
  await render({ stale: true, refreshing: true })
  expect(host.querySelector('[data-preview-stale]')?.textContent).toBe(copy.refreshing)
})

it('puts the bridge before every other script, and a place on the page cannot end it', () => {
  const html = withPreviewBridge('<html><head lang="x"><script>own()</script></head></html>', '#</script><script>bad()')
  expect(html.indexOf('postMessage')).toBeLessThan(html.indexOf('own()'))
  expect(html).not.toContain('bad()</script>')
  expect(html).not.toContain('#</script>')
  expect(placeOf('/zh-CN/products/lamp?x=1#a')).toEqual({ address: '/zh-CN/products/lamp', hash: '#a' })
  expect(placeOf('https://shop.preview.invalid/about')).toEqual({ address: '/about', hash: '' })
})
