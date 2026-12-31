// @vitest-environment happy-dom
// Wave 2, lane "canvas", review findings 3 and 8, in the whole editor. 3: no Link button and no panel stays behind when the
// device is switched or the draft is saved. 8: Enter on a section leads on to the buttons of its links and icons, and the window
// starts with a way past its tools to the page. That the way shows itself when it has the focus is in the bench script.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hero, pageOf } from './c3-pr2299-review1-box.ts'
import { closeEditor, editorWindow, loadParts, openEditor, until } from './c3-pr2299-window.ts'
import { canvas, clickLink, everywhere, iconPanel, linkButtons, linkPanel, part, parts, press, pressLinkButton, settle, typing } from './w2-canvas-box.ts'

const server = vi.hoisted(() => ({ saveDraftAction: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ ...server, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

beforeAll(loadParts, 60_000)
beforeEach(() => {
  server.saveDraftAction.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const link = { kind: 'url', href: 'https://old.example/' }
const point = (icon: string, title: string) => ({ icon, title })
const PAGE = pageOf(
  hero,
  { type: 'Button', props: { id: 'button', _v: 1, action: { label: 'Ask us', link }, style: 'primary', align: 'start' } },
  { type: 'FeatureStrip', props: { id: 'strip', _v: 1, items: [point('truck', 'Fast'), point('award', 'Good')] } },
)
const show = async (options: Partial<Parameters<typeof openEditor>[0]> = {}) => {
  await openEditor({ page: PAGE, ...options })
  await until(() => everywhere('[data-puck-component="strip"]').length > 0, 'drawing the page')
}
/** A press with the mouse, which the browser follows with the focus */
const pressOn = async (element: HTMLElement | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  const send = (type: string, make: typeof MouseEvent) => element.dispatchEvent(new make(type, { bubbles: true, cancelable: true, button: 0 }))
  await act(async () => {
    send('pointerdown', PointerEvent)
    if (send('mousedown', MouseEvent)) element.focus()
    send('pointerup', PointerEvent)
    send('mouseup', MouseEvent)
    send('click', MouseEvent)
  })
  await settle(200)
}
const save = () => [...editorWindow().querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Save draft')

describe('finding 3: nothing of an open link panel is left behind', () => {
  it.each([
    ['the device is switched', () => editorWindow().querySelector<HTMLElement>('[data-editor-device="phone"]')],
    ['the draft is saved', save],
  ])(
    'when %s, and the next click shows one Link button',
    async (_name, control) => {
      await show()
      await clickLink(canvas('button').querySelector('a') as Element)
      await pressLinkButton()
      expect(linkPanel()).not.toBeNull()
      await pressOn(control())
      expect([linkButtons().length, everywhere('[data-ec-link-panel]').length]).toEqual([0, 0])
      await clickLink(canvas('button').querySelector('a') as Element)
      expect(linkButtons()).toHaveLength(1)
    },
    40_000,
  )
})

describe('finding 8: with the keyboard', () => {
  it.each([
    ['link', 'button', 'action.link'],
    ['icon', 'strip', 'items.0.icon'],
  ])(
    'Enter on a section puts the focus on the first button of its list: a %s',
    async (kind, id, path) => {
      await show()
      const section = canvas(id)
      section.focus()
      await press(section, 'Enter')
      await until(() => parts().length > 0, 'the list of the section')
      await settle(200)
      expect(parts()[0]?.dataset).toMatchObject({ ecPart: kind, ecPath: path })
      expect(document.activeElement).toBe(part(path))
      expect([linkPanel(), iconPanel(), typing()]).toEqual([null, null, null])
    },
    40_000,
  )

  it('Enter on another section leads to the list of that one', async () => {
    await show()
    for (const [id, path] of [
      ['button', 'action.link'],
      ['strip', 'items.0.icon'],
    ] as const) {
      canvas(id).focus()
      await press(canvas(id), 'Enter')
      await settle(200)
      expect(document.activeElement, id).toBe(part(path))
    }
  }, 40_000)

  it('a click on a section does not move the focus to its list', async () => {
    await show()
    await pressOn(canvas('strip'))
    expect(parts().length).toBeGreaterThan(0)
    expect(parts()).not.toContain(document.activeElement)
  }, 40_000)

  const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]'
  const first = () => [...editorWindow().querySelectorAll<HTMLElement>(FOCUSABLE)].find((element) => element.tabIndex >= 0)

  it.each([
    ['en', 1440, 'Skip to the page'],
    ['zh-CN', 1440, '跳到页面'],
    ['en', 834, 'Skip to the page'],
  ] as const)(
    'the window starts with a way to the first section, in %s at %i pixels',
    async (locale, width, words) => {
      await show({ locale, width, props: { uiLocale: locale } })
      const skip = first()
      expect(skip?.textContent?.trim()).toBe(words)
      // it can get the focus: it is only out of sight, not taken away
      expect(skip?.closest('[hidden], [inert], [aria-hidden="true"]') ?? null).toBeNull()
      expect(skip?.className).not.toMatch(/(?:^|\s)(?:hidden|invisible)(?:\s|$)/)
      expect(skip?.className).toMatch(/(?:^|[\s:])(?:min-h-11|h-11|size-11)(?:\s|$)/)
      skip?.focus()
      await act(async () => skip?.click())
      await settle(200)
      const section = canvas('hero')
      expect(section.ownerDocument.activeElement).toBe(section)
      // the address of the editor stays what it was
      expect(window.location.hash).toBe('')
    },
    40_000,
  )
})
