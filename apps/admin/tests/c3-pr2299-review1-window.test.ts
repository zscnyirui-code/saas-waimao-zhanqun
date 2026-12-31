// @vitest-environment happy-dom
// PR #2299, review round 1, R8: the Undo button does not name a step it does not take back, the way back to the easy editor can
// be hit with a finger, and the focus ring of the popular sections is not cut off.
// happy-dom has no layout: sizes and room are read from the class names, so the look itself is still for a browser.
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { sectionName } from '@/editor/section-catalog'
import { hero, pageOf, section, text } from './c3-pr2299-review1-box.ts'
import {
  type Block,
  click,
  closeEditor,
  content,
  dispatch,
  editorWindow,
  loadParts,
  openEditor,
  ROOT_ZONE,
  select,
  settle,
  tool,
  until,
} from './c3-pr2299-window.ts'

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

beforeAll(loadParts, 60_000)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const undoButton = () => editorWindow().querySelector<HTMLButtonElement>('[data-editor-undo]') as HTMLButtonElement
/** Everything the button says about itself */
const undoSays = () => {
  const button = undoButton()
  return [
    ...new Set([button.title, button.getAttribute('aria-label') ?? '', button.getAttribute('data-undo-step') ?? '', button.textContent ?? ''].filter(Boolean)),
  ]
}
const change = async (at: number, props: object) => {
  const block = content()[at] as Block
  await dispatch({ type: 'replace', destinationIndex: at, destinationZone: ROOT_ZONE, data: { ...block, props: { ...block.props, ...props } } })
  await settle(400)
}

describe('the Undo button', () => {
  const TYPES = ['Hero', 'RichText', 'Icon'] as const
  const open = (locale: 'en' | 'zh-CN') =>
    openEditor({
      page: pageOf(hero, section('RichText', 'text', text('Lamps')), { type: 'Icon', props: { id: 'icon', icon: 'box', size: 'sm', align: 'start' } }),
      locale,
      props: { uiLocale: locale },
    })
  /** Every name in it is that of the section the step was made in */
  const namesOnly = (type: string, locale: 'en' | 'zh-CN') => {
    const copy = locale === 'en' ? en : zhCN
    const others = TYPES.filter((other) => other !== type).map((other) => sectionName(other, locale))
    for (const words of undoSays()) {
      expect(words).toContain(copy.undo)
      const rest = words.replace(copy.undo, '').replace(sectionName(type, locale), '')
      expect(others.filter((name) => rest.includes(name))).toEqual([])
      if (rest === words.replace(copy.undo, '')) expect(rest).toBe('')
    }
  }

  it.each(['en', 'zh-CN'] as const)(
    'names no other section than the one that was changed: %s',
    async (locale) => {
      await open(locale)
      await change(1, { content: text('Lamps for ships') })
      for (const selected of [null, 0, 2, 1]) {
        await select(selected)
        namesOnly('RichText', locale)
      }
    },
    20_000,
  )

  it('does not name the first section after another one was added', async () => {
    await open('en')
    await dispatch({ type: 'insert', componentType: 'Faq', destinationIndex: 3, destinationZone: ROOT_ZONE })
    await settle(400)
    await select(null)
    namesOnly('Faq', 'en')
  })

  it('is only Undo while there is nothing to take back', async () => {
    await open('en')
    await select(1)
    expect(undoButton().disabled).toBe(true)
    expect(undoSays()).toEqual([en.undo])
  })
})

/** What a class like min-h-11 or h-11 comes to, in pixels */
const least = (element: Element, names: string) =>
  Math.max(0, ...[...element.classList].map((name) => Number(new RegExp(`^(?:${names})-(\\d+(?:\\.\\d+)?)$`).exec(name)?.[1] ?? 0) * 4))

it.each([768, 1440])('the way back to the easy editor is at least 44 high at a width of %i', async (width) => {
  await openEditor({ page: pageOf(hero), width, view: 'advanced' })
  const back = document.querySelector('[data-editor-easy]')
  if (!back) throw new Error('no way back')
  expect(back.textContent).toBe(en.simple)
  expect(least(back, 'min-h|h|size')).toBeGreaterThanOrEqual(44)
  await click(back)
  await settle()
  expect(document.querySelector('[data-editor-window]')).not.toBeNull()
})

it('the focus ring of a popular section has room on every side, or is drawn inside', async () => {
  await openEditor({ page: pageOf(hero) })
  await tool('add')
  await until(() => document.querySelector('[data-quick-add]') !== null, 'showing the strip')
  const cards = [...document.querySelectorAll<HTMLElement>('[data-quick-add]')]
  await act(async () => cards[0]?.focus())
  // globals.css: an outline of 2 at a distance of 2, and a halo of 4
  const RING = 4
  const wrong = cards.filter((card) => {
    if (/focus-visible:(?:-outline-offset-|outline-offset-\[-|ring-inset|inset-ring)/.test(card.className)) return false
    const strip = card.closest('[data-embla-carousel]')
    for (let part = card.parentElement; part && part !== strip; part = part.parentElement) {
      if (!/(?:^|\s)overflow(?:-[xy])?-(?:hidden|clip|auto|scroll)/.test(part.className)) continue
      const room = { t: ['p', 'py', 'pt'], b: ['p', 'py', 'pb'], l: ['p', 'px', 'pl', 'ps'], r: ['p', 'px', 'pr', 'pe'] }
      if (Object.values(room).some((names) => least(part, names.join('|')) < RING)) return true
    }
    return false
  })
  expect(wrong.map((card) => card.textContent)).toEqual([])
})
