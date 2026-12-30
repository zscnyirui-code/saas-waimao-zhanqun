// @vitest-environment happy-dom
// The easy editor with every part in it: real EditorClient, real Puck, real library, templates, looks, motion and settings.
// The server is replaced. happy-dom has no layout, so dragging and typing on the page are for the browser test.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'

const { save, publish, templates } = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn(), templates: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: publish }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: templates }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

const SITE = '11111111-1111-4111-8111-111111111111'
const PAGE = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', headline: 'Lamps', align: 'start', media: { kind: 'none' } } },
    { type: 'ProductGrid', props: { id: 'grid', title: 'Our products', source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true } },
  ],
} as unknown as PageData

let host: HTMLDivElement
let root: Root
let looks: { method: string; body?: Record<string, unknown> }[]
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const tool = (name: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-editor-tool="${name}"]`)?.click())
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: {
        appStore: { getState: () => { dispatch: (action: unknown) => void; state: { data: { content: { type: string; props: object }[] } } } }
      }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const select = async (index: number | null) => {
  await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: index === null ? null : { index, zone: 'root:default-zone' } } }))
  await settle()
}

async function open() {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  root = createRoot(host)
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(
          ToastProvider,
          { locale: 'en' } as never,
          h(
            EditorFrame,
            { initialView: 'easy', hasCanvas: true, closeLabel: 'Close' } as never,
            h(EditorClient, {
              initialPage: PAGE,
              locale: 'en',
              requiredBlockIds: [],
              baseThemeId: 'lighting-industrial',
              persisted: { siteId: SITE, pageId: '22222222-2222-4222-8222-222222222222', draftVersion: 7 },
              initialPages: [{ pageId: '22222222-2222-4222-8222-222222222222', route: '/', pageType: 'HOME' }] as never,
            }),
          ),
        ),
      ),
    ),
  )
  await vi.waitFor(() => expect(host.querySelector('[data-testid="drawer-item:FeatureStrip"]')).not.toBeNull())
  await settle()
}

beforeAll(async () => {
  // the parts are files of their own, loaded when the window shows them
  await Promise.all([
    import('@/editor/section-library'),
    import('@/editor/canvas-click-edit'),
    import('@/editor/section-toolbar'),
    import('@/editor/motion-panel'),
    import('@/app/editor/template-start'),
  ])
}, 60_000)
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  templates.mockReset().mockResolvedValue({ ok: false })
  looks = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (_url: string, init: { method?: string; body?: string } = {}) => {
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
    looks.push({ method: init.method ?? 'GET', ...(body ? { body } : {}) })
    return Response.json({ siteId: SITE, themeId: body?.themeId ?? 'lighting-industrial', overrides: {}, updatedAt: `t${looks.length}`, canEdit: true })
  })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('has every tool, and says none of the words of the people who build editors', async () => {
  await open()
  const tools = [...host.querySelectorAll('[data-editor-tool]')].map((button) => button.getAttribute('data-editor-tool'))
  expect(tools).toEqual(['add', 'combinations', 'templates', 'style', 'motion', 'pages'])
  expect(host.querySelector('[data-editor-window]')?.textContent).not.toMatch(/\b(component|container|variant)s?\b/i)
})

it('names a section in its settings as the library does, and counts with buttons', async () => {
  await open()
  await select(1)
  const picked = () => store().state.data.content[1]?.props as { limit: number }
  const panel = host.querySelector('[data-editor-window]') as HTMLElement
  expect(panel.textContent).toContain('Products to show')
  expect(panel.textContent).not.toContain('Product grid')
  expect(panel.querySelector('input[type="number"]')).toBeNull()

  const more = panel.querySelector<HTMLButtonElement>('button[aria-label="One more"]') as HTMLButtonElement
  await act(async () => more.click())
  expect(picked().limit).toBe(13)
  await act(async () => panel.querySelector<HTMLButtonElement>('button[aria-label="One fewer"]')?.click())
  expect(picked().limit).toBe(12)
})

it('stops counting where the section does', async () => {
  await open()
  await select(1)
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) as HTMLButtonElement
  for (let n = 0; n < 11; n++) await act(async () => button('One fewer').click())
  expect(host.querySelector('[data-number-of="limit"]')?.textContent).toBe('1')
  expect(button('One fewer').getAttribute('aria-disabled')).toBe('true')
  await act(async () => button('One fewer').click())
  expect(store().state.data.content[1]?.props).toMatchObject({ limit: 1 })
})

it('reads the templates each time their panel opens, so they count what is on the pages now', async () => {
  await open()
  expect(templates).not.toHaveBeenCalled()
  await tool('templates')
  await settle()
  expect(templates).toHaveBeenCalledTimes(1)
  await tool('pages')
  await tool('templates')
  await settle()
  expect(templates).toHaveBeenCalledTimes(2)
})

it('draws the page in a look as soon as it is chosen', async () => {
  await open()
  const drawn = () =>
    [
      ...document.querySelectorAll('style'),
      ...[...document.querySelectorAll('iframe')].flatMap((f) => [...(f.contentDocument?.querySelectorAll('style') ?? [])]),
    ]
      .map((style) => style.textContent ?? '')
      .find((css) => css.includes('.editor-canvas-root'))
  const before = drawn()
  expect(before).toBeTruthy()
  await tool('style')
  await act(async () => host.querySelector<HTMLButtonElement>('[data-theme-id="appliance-minimal"]')?.click())
  await settle(200)
  expect(looks.at(-1)).toMatchObject({ method: 'PUT', body: { themeId: 'appliance-minimal', rearrangeBlocks: false, publish: false } })
  expect(drawn()).not.toBe(before)
})
