// @vitest-environment happy-dom
// The look of a ready-made combination in the real window of the easy editor: chosen in the library, it reaches the canvas
// through the style panel, which is there although another panel is open.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { defaultBaseTheme } from '@/editor/block-preview'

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
  vi.stubGlobal('IntersectionObserver', undefined)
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

it('the canvas takes the look at once, and Style offers the way back', async () => {
  await open()
  await tool('add')
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text)
  // the pictures in the library are drawn in what the canvas is drawn in
  const colors = () => {
    const picture = host.querySelector('[data-section-card="CtaBanner"] [data-section-thumbnail] > div')?.shadowRoot
    return [...(picture?.adoptedStyleSheets ?? [])].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n')
  }
  const furniture = defaultBaseTheme('furniture-warm').tokens.color.primary
  expect(colors()).toContain('--color-primary')
  expect(colors()).not.toContain(furniture)
  await act(async () => button('Use the colors and letters of Furniture')?.click())
  await act(async () => button('Use them')?.click())
  await settle(200)
  expect(looks.at(-1)).toMatchObject({ method: 'PUT', body: { themeId: 'furniture-warm' } })
  expect(colors()).toContain(furniture)

  await tool('style')
  expect(button('Go back to the look before')).toBeDefined()
})
