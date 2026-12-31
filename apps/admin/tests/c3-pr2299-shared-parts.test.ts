// @vitest-environment happy-dom
// PR #2299 changes the editor. The upload box and the counting numbers are on many other screens, so they stay what they were:
// a plain label that answers at once, and plain text that counts up.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NumberTicker } from '@/components/magicui/number-ticker'
import { UploadDropzone } from '@/components/ui/upload-dropzone'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('the upload box is a label for its file field, and shows a file above it in the same moment', async () => {
  const chosen = vi.fn()
  await act(async () => root.render(h(UploadDropzone, { title: 'Drop a file', onFilesSelected: chosen } as never)))
  const box = host.querySelector<HTMLLabelElement>('[data-slot="upload-dropzone"]') as HTMLLabelElement
  // a role would take the label away from the field for a screen reader
  expect([box.tagName, box.getAttribute('role'), box.getAttribute('tabindex')]).toEqual(['LABEL', null, null])
  expect(host.querySelector('input[type="file"]')?.id).toBe(box.htmlFor)
  const icon = box.querySelector('svg')
  expect([icon?.getAttribute('width'), icon?.getAttribute('height'), icon?.getAttribute('stroke-width')]).toEqual(['20', '20', '2'])

  const drag = (type: string, files: File[] = []) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'] } })
    act(() => void box.dispatchEvent(event))
    return event
  }
  expect(drag('dragover').defaultPrevented).toBe(true)
  expect(box.dataset.state).toBe('dragover')
  drag('dragleave')
  expect(box.dataset.state).toBe('default')
  const file = new File(['x'], 'lamp.png')
  drag('drop', [file])
  expect(chosen.mock.calls).toEqual([[[file]]])
})

it('a number counts up as plain text and ends on the number', async () => {
  let enter = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly tell: (entries: object[]) => void) {}
      observe(target: Element) {
        enter = () => this.tell([{ target, isIntersecting: true }])
      }
      unobserve() {}
      disconnect() {}
    },
  )
  // the animation library asks whether it was given an element, and Node's own EventTarget would say no
  vi.stubGlobal('EventTarget', Object.getPrototypeOf(Node.prototype).constructor)
  // happy-dom takes the bare question for a yes
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }))
  await act(async () => root.render(h(NumberTicker, { value: 12345, locale: 'en-US' } as never)))
  expect(host.innerHTML).toBe('<span class="tabular-nums">12,345</span>')
  await act(async () => enter())
  const seen = new Set<string>()
  for (const end = Date.now() + 1_500; Date.now() < end; await act(async () => new Promise((done) => setTimeout(done, 30)))) {
    expect(host.firstElementChild?.children).toHaveLength(0)
    seen.add(host.textContent ?? '')
  }
  expect(seen.size).toBeGreaterThan(3)
  expect([...seen].at(-1)).toBe('12,345')
})
