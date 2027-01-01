// Opens the real page editor in happy-dom for the tests of PR #2299: real EditorClient, real Puck, every part of the window.
// The server is replaced by the test file itself, since vi.mock works per file.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'

export type Block = { type: string; props: Record<string, unknown> }
interface PuckState {
  dispatch: (action: unknown) => void
  history: { histories: unknown[]; back: () => void; forward: () => void }
  state: { data: { content: Block[] }; ui: Record<string, unknown> }
}

export const SITE = '11111111-1111-4111-8111-111111111111'
export const PAGE_ID = '22222222-2222-4222-8222-222222222222'
export const ROOT_ZONE = 'root:default-zone'

let host: HTMLDivElement | null = null
let root: Root | null = null

export const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
export const store = () =>
  (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => PuckState } } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
export const content = () => store().state.data.content
export const dispatch = (action: unknown) => act(async () => store().dispatch(action))
export const editorWindow = () => {
  const found = document.querySelector<HTMLElement>('[data-editor-window]')
  if (!found) throw new Error('the easy editor is not open')
  return found
}
export const click = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to click')
  await act(async () => (element as HTMLElement).click())
}
export const tool = async (name: string) => {
  await click(editorWindow().querySelector(`[data-editor-tool="${name}"]`))
  await settle()
}
export const select = async (index: number | null) => {
  await dispatch({ type: 'setUi', ui: { itemSelector: index === null ? null : { index, zone: ROOT_ZONE } } })
  await settle()
}
export const until = async (done: () => boolean, what: string, ms = 4_000) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await settle(20)
  if (!done()) throw new Error(`${what} did not happen`)
}
/** Puts text into a field the way a keyboard does: the value changes, then the field says so */
export const typeInto = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

export interface OpenOptions {
  page: unknown
  width?: number
  locale?: 'en' | 'zh-CN'
  view?: 'easy' | 'advanced'
  props?: Partial<Parameters<typeof EditorClient>[0]>
}

export async function openEditor({ page, width = 1440, locale = 'en', view = 'easy', props = {} }: OpenOptions) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width, height: 900 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root?.render(
      h(
        NextIntlClientProvider,
        { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never,
        h(
          ToastProvider,
          { locale } as never,
          h(
            EditorFrame,
            { initialView: view, hasCanvas: true, closeLabel: 'Close' } as never,
            h(EditorClient, {
              initialPage: page as PageData,
              locale: 'en',
              requiredBlockIds: [],
              persisted: { siteId: SITE, pageId: PAGE_ID, draftVersion: 7 },
              initialPages: [{ pageId: PAGE_ID, route: '/', pageType: 'HOME' }] as never,
              ...props,
            }),
          ),
        ),
      ),
    ),
  )
  await settle(120)
}

export async function closeEditor() {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
  window.history.replaceState(null, '', '/')
}

/** The parts of the window are files of their own; loading them first keeps the waits in the tests short */
export const loadParts = () =>
  Promise.all([
    import('@/editor/section-library'),
    import('@/editor/canvas-click-edit'),
    import('@/editor/section-toolbar'),
    import('@/editor/motion-panel'),
    import('@/app/editor/template-start'),
  ])
