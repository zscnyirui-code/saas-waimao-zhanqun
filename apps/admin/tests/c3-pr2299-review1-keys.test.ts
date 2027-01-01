// @vitest-environment happy-dom
// PR #2299, review round 1, R1: a key pressed in the box for formatted text is for the text in it. Puck listens for the same
// keys on the whole page, so it would take back a step of the page, or remove the section, behind the text.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { box, boxText, element, enter, hero, PAUSE, pageOf, press, section, stored, text, type, typeAtOnce } from './c3-pr2299-review1-box.ts'
import { type Block, click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, select, settle, store } from './c3-pr2299-window.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: async () => ({ ok: true, draftVersion: 8 }), previewAction: vi.fn(), publishAction: vi.fn() }))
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

const TEXT = 1
const types = () => content().map((block) => block.type)
/** The step of the page's own history that is shown */
const pageStep = () => (store().history as unknown as { index: number }).index
const open = async (doc: unknown = text('Lamps')) => {
  await openEditor({ page: pageOf(hero, section('RichText', 'text', doc)) })
  await select(TEXT)
}
/** Three steps of typing with pauses between them */
const typeThree = async () => {
  await enter()
  for (const words of [' for', ' big', ' ships']) await type(words)
  expect(stored(TEXT)).toEqual(text('Lamps for big ships'))
}

beforeAll(loadParts, 60_000)
beforeEach(() => vi.clearAllMocks())
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('undo inside the box', () => {
  it('goes back step by step to the text the box was opened with, and never forward', async () => {
    await open()
    await typeThree()
    const seen: string[] = []
    for (let n = 0; n < 7; n++) {
      await press(element(), 'z', { ctrl: true })
      await settle(PAUSE)
      seen.push(boxText())
      expect(stored(TEXT)).toEqual(text(boxText()))
    }
    const full = 'Lamps for big ships'
    expect(seen.filter((now, n) => !full.startsWith(now) || now.length > (seen[n - 1] ?? full).length)).toEqual([])
    expect(new Set(seen).size).toBeGreaterThan(1)
    expect(seen.at(-1)).toBe('Lamps')
  }, 40_000)

  it.each([
    ['Ctrl+Shift+Z', { key: 'z', shift: true }],
    ['Ctrl+Y', { key: 'y', shift: false }],
  ])(
    'is itself undone with %s, step by step',
    async (_name, { key, shift }) => {
      await open()
      await typeThree()
      for (let n = 0; n < 4; n++) {
        await press(element(), 'z', { ctrl: true })
        await settle(PAUSE)
      }
      expect(boxText()).toBe('Lamps')
      const seen: string[] = []
      for (let n = 0; n < 4; n++) {
        await press(element(), key, { ctrl: true, shift })
        await settle(PAUSE)
        seen.push(boxText())
      }
      expect(seen.filter((now, n) => now.length < (seen[n - 1] ?? 'Lamps').length)).toEqual([])
      expect(seen.at(-1)).toBe('Lamps for big ships')
      expect(stored(TEXT)).toEqual(text('Lamps for big ships'))
    },
    40_000,
  )

  it('leaves the page alone when nothing was typed in the box', async () => {
    await open()
    await dispatch({ type: 'insert', componentType: 'Faq', destinationIndex: 2, destinationZone: ROOT_ZONE })
    await settle(PAUSE)
    await select(TEXT)
    await settle(PAUSE)
    await enter()
    expect(types()).toEqual(['Hero', 'RichText', 'Faq'])
    const before = pageStep()
    for (let n = 0; n < 3; n++) {
      await press(element(), 'z', { ctrl: true })
      await settle()
    }
    expect(types()).toEqual(['Hero', 'RichText', 'Faq'])
    expect(boxText()).toBe('Lamps')
    expect(pageStep()).toBe(before)
  }, 20_000)
})

describe('the shortcuts of the page', () => {
  it.each([
    ['Ctrl+Z', 'z', { ctrl: true }],
    ['Cmd+Z', 'z', { meta: true }],
    ['Ctrl+Shift+Z', 'z', { ctrl: true, shift: true }],
    ['Cmd+Shift+Z', 'z', { meta: true, shift: true }],
    ['Ctrl+Y', 'y', { ctrl: true }],
    ['Cmd+Y', 'y', { meta: true }],
  ])(
    'do not hear %s from the box',
    async (_name, key, held) => {
      await open()
      // a page with steps on both sides of the one that is shown
      for (const words of ['One', 'Two', 'Three']) {
        const block = content()[0] as Block
        await dispatch({ type: 'replace', destinationIndex: 0, destinationZone: ROOT_ZONE, data: { ...block, props: { ...block.props, headline: words } } })
        await settle(400)
      }
      await click(editorWindow().querySelector('[data-editor-undo]'))
      await settle(400)
      await select(TEXT)
      await enter()
      const shown = content()[0]?.props.headline
      expect(shown).toBe('Two')
      await press(element(), key, held)
      await settle()
      expect(content()[0]?.props.headline).toBe(shown)
    },
    20_000,
  )

  it.each([
    ['bold', 'b'],
    ['italic', 'i'],
  ])('leave %s to the box', async (mark, key) => {
    await open()
    await enter('all')
    const mode = store().state.ui.previewMode
    await press(element(), key, { ctrl: true })
    await settle()
    expect(stored(TEXT)).toEqual({ blocks: [{ type: 'p', children: [{ text: 'Lamps', [mark]: true }] }] })
    // Ctrl+I is also how Puck switches the page between editing and trying out
    expect(store().state.ui.previewMode).toBe(mode)
  })

  it('are not left half pressed by a shortcut in the box', async () => {
    await open()
    await enter()
    await type('!')
    await press(element(), 'b', { ctrl: true })
    await select(null)
    const before = JSON.stringify(content())
    await press(document.body, 'z')
    await press(document.body, 'i')
    await settle()
    expect(JSON.stringify(content())).toBe(before)
  })
})

describe('Backspace and Delete', () => {
  it.each(['Backspace', 'Delete'])('%s in an empty text does not remove the section', async (key) => {
    await open(text(' '))
    await enter()
    await press(element(), key)
    await settle()
    expect(types()).toEqual(['Hero', 'RichText'])
  })

  it.each(['Backspace', 'Delete'])('%s on a button of the box does not remove the section', async (key) => {
    await open()
    const button = element().closest('[data-tiptap-editor]')?.querySelector<HTMLElement>('[role="toolbar"] button')
    if (!button) throw new Error('the box has no buttons')
    button.focus()
    await press(button, key)
    await settle()
    expect(types()).toEqual(['Hero', 'RichText'])
    expect(boxText()).toBe('Lamps')
  })
})

describe('after leaving the box', () => {
  it('the shortcut and the button of the page take back what was typed, and bring it again', async () => {
    await open()
    await enter()
    await typeAtOnce(' for')
    await typeAtOnce(' ships')
    element().blur()
    await press(document.body, 'z', { ctrl: true })
    await settle(400)
    expect(stored(TEXT)).toEqual(text('Lamps for'))
    await press(document.body, 'z', { ctrl: true, shift: true })
    await settle(400)
    expect(stored(TEXT)).toEqual(text('Lamps for ships'))
    await click(editorWindow().querySelector('[data-editor-undo]'))
    await settle(400)
    expect(stored(TEXT)).toEqual(text('Lamps for'))
    await select(TEXT)
    expect(box().getText()).toBe('Lamps for')
  }, 20_000)

  it('Delete removes the section that is selected', async () => {
    await open()
    await enter()
    element().blur()
    await press(document.body, 'Delete')
    await settle()
    expect(types()).toEqual(['Hero'])
  })
})
