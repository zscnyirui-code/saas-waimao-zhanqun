// @vitest-environment happy-dom
// A grid in the whole easy editor: the picture window of a tile lets go of nothing (4), a standing hint says how a tile
// gets bigger (5), and tiles are added inside the grid (6). Real EditorClient, real Puck, the canvas in a frame of its own.
// Real pixels and a real mouse: e2e/editor-tile-grid.spec.ts.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TOTAL_BLOCKS, measurePageTree } from '@/editor/dnd-guards'
import { fromPuckData } from '@/editor/puck-data'
import { type Block, click, closeEditor, content, dispatch, editorWindow, loadParts, openEditor, ROOT_ZONE, settle, store, until } from './c3-pr2299-window.ts'

const PHOTO = [1, 2].map((n) => `00000000-0000-4000-8000-00000000b10${n}`) as [string, string]
const { save, lock } = vi.hoisted(() => ({ save: vi.fn(), lock: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({
  editorPhotosAction: async () =>
    PHOTO.map((assetId, n) => ({ assetId, label: `Photo ${n + 1}`, alt: `Photo ${n + 1}`, origin: 'UPLOADED', publicReady: true })),
}))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: async () => ({ ok: false }) }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: lock,
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

// The clock of the editor runs fast here: every wait below is as long as it says for every timer of Puck and of the editor,
// in the same order, and about a tenth of it for the run. What is no timer (React, promises) takes the time it takes.
const realInterval = globalThis.setInterval
const stopReal = globalThis.clearInterval
let clock: ReturnType<typeof setInterval>
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  clock = realInterval(() => vi.advanceTimersByTime(10), 1)
})
afterAll(() => {
  stopReal(clock)
  vi.useRealTimers()
})

type Locale = 'en' | 'zh-CN'
const text = (id: string): Block => ({ type: 'Heading', props: { id, _v: 1, text: `Words of ${id}`, level: 'h3', align: 'start' } })
const picture = (id: string, assetId = PHOTO[0]): Block => ({ type: 'Image', props: { id, _v: 1, image: { assetId, alt: 'As it was' }, aspect: 'auto' } })
const grid = (...items: Block[]): Block => ({ type: 'Grid', props: { id: 'g', _v: 1, columns: 3, gap: 'md', items } })
const page = (...blocks: Block[]) => ({ root: { props: { title: 'Home' } }, content: blocks })
const openPage = (blocks: Block[], locale: Locale = 'en') => openEditor({ page: page(...blocks), locale, props: { uiLocale: locale } })

const canvas = (): Document => {
  const found = [...document.querySelectorAll('iframe')].map((f) => f.contentDocument).find((d) => d?.querySelector('[data-puck-component]'))
  if (!found) throw new Error('no canvas')
  return found
}
const section = (id: string) => {
  const found = canvas().querySelector<HTMLElement>(`[data-puck-component="${id}"]`)
  if (!found) throw new Error(`${id} is not on the canvas`)
  return found
}
const choose = async (index: number | null, zone = ROOT_ZONE) => {
  await dispatch({ type: 'setUi', ui: { itemSelector: index === null ? null : { index, zone } } })
  await settle(150)
}
const everything = () => [document, canvas()]
const pageIds = () => content().map((block) => String(block.props.id))
const tiles = () => (content().find((block) => block.type === 'Grid')?.props.items ?? []) as Block[]
const tileIds = () => tiles().map((tile) => String(tile.props.id))
const puckHistory = () => store().history as unknown as { index: number; histories: { state: { data: { content: Block[] } } }[] }
const undo = async () => {
  await settle(350)
  await act(async () => store().history.back())
  await settle(100)
}
const isValid = () => {
  const read = fromPuckData({ root: { props: { title: 'Home' } }, content: content() }, FULL_BLOCK_REGISTRY)
  return read.ok ? [] : read.issues
}

beforeAll(loadParts, 60_000)
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
  lock.mockReset().mockResolvedValue({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' })
  vi.stubGlobal('fetch', async () => Response.json({ themeId: 'lighting-industrial', overrides: {}, updatedAt: 't1', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------- 4. the picture window

describe('4. closing the picture window of a tile keeps the tile', () => {
  const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]')
  /** A click on a tile's picture, with everything a mouse sends */
  const clickPicture = async (id: string) => {
    const img = section(id).querySelector('img')
    if (!img) throw new Error(`${id} shows no picture`)
    const view = canvas().defaultView as Window & typeof globalThis
    await act(async () => void img.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true })))
    await settle(150)
    await until(() => document.querySelector('dialog[open] [data-tile]') !== null, 'the picture window')
  }
  const kept = (id: string) => {
    expect(dialog(), 'the window is closed').toBeNull()
    const at = store().state.ui.itemSelector as { index: number; zone: string } | null
    expect(at, 'a tile is selected').not.toBeNull()
    expect(at?.zone).toBe('g:items')
    expect(tileIds()[at?.index ?? -1]).toBe(id)
    const [handle, more] = canvas().querySelectorAll('[data-grid-handle]')
    expect(more).toBeUndefined()
    expect(handle?.closest('[data-puck-component]')?.getAttribute('data-puck-component'), 'the handle').toBe(id)
    expect(canvas().querySelector(`[data-section-toolbar="${id}"] [data-section-tool="size"]`), '"Size" in the bar').not.toBeNull()
  }
  const openOn = async (index: number) => {
    await openPage([grid(picture('p'), picture('q', PHOTO[1]), text('a'))])
    const id = index === 0 ? 'p' : 'q'
    await clickPicture(id)
    return id
  }

  it.each([0, 1])('by the X, tile %i', async (index) => {
    const id = await openOn(index)
    await click(dialog()?.querySelector('button[aria-label="Close"]'))
    await settle(150)
    kept(id)
  })

  it('by a press beside it', async () => {
    const id = await openOn(0)
    const window_ = dialog() as HTMLDialogElement
    const panel = window_.firstElementChild as HTMLElement
    panel.getBoundingClientRect = () => new DOMRect(400, 200, 600, 500)
    await act(async () => {
      const at = { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 0 }
      for (const type of ['pointerdown', 'pointerup']) window_.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 1, isPrimary: true }))
      // the browser sends the click after the window has already closed
      window_.dispatchEvent(new MouseEvent('click', at))
    })
    await settle(150)
    kept(id)
  })

  it('by Escape, as today', async () => {
    const id = await openOn(0)
    // what a browser does for Escape in a modal dialog
    await act(async () => {
      const window_ = dialog()
      if (window_?.dispatchEvent(new Event('cancel', { cancelable: true }))) window_.close()
    })
    await settle(150)
    kept(id)
  })

  it('by choosing another picture, which is then in the tile', async () => {
    const id = await openOn(0)
    await click(document.querySelector(`dialog[open] [data-tile="${PHOTO[1]}"]`))
    await settle(150)
    expect((tiles()[0]?.props.image as { assetId: string }).assetId).toBe(PHOTO[1])
    kept(id)
  })

  it('by choosing the picture that is there already', async () => {
    const id = await openOn(0)
    await click(document.querySelector(`dialog[open] [data-tile="${PHOTO[0]}"]`))
    await settle(150)
    kept(id)
  })
})

// ---------------------------------------------------------------- 5. the hint

describe('5. a standing hint says how a tile gets bigger', () => {
  const HINT: Record<Locale, readonly RegExp[]> = {
    en: [/click/i, /\btile/i, /drag/i, /corner/i, /bigger|larger/i],
    'zh-CN': [/点/, /格|块/, /拖/, /角/, /大/],
  }
  /** The smallest elements on screen that say all of it */
  const hints = (locale: Locale): HTMLElement[] =>
    everything().flatMap((doc) => {
      const says = (el: Element) => HINT[locale].every((word) => word.test(el.textContent ?? ''))
      return [...doc.querySelectorAll<HTMLElement>('body *')].filter(
        (el) => says(el) && ![...el.children].some(says) && !el.closest('script, style, template, dialog, [hidden], .sr-only, details:not([open])'),
      )
    })

  it.each(['en', 'zh-CN'] as const)(
    'for the grid and for each of its tiles, and for nothing else (%s)',
    async (locale) => {
      await openPage(
        [
          grid(text('a'), picture('p')),
          text('outside'),
          { type: 'Columns', props: { ...FULL_BLOCK_REGISTRY.get('Columns')?.defaults, id: 'c', _v: 1, first: [text('in-columns')] } },
        ],
        locale,
      )
      await choose(1)
      expect(hints(locale), 'for a section of the page').toEqual([])
      for (const [index, zone] of [
        [0, ROOT_ZONE],
        [0, 'g:items'],
        [1, 'g:items'],
      ] as const) {
        await choose(index, zone)
        const found = hints(locale)
        expect.soft(found, `hints with ${index} of ${zone} selected`).toHaveLength(1)
        // over the handle it would take the press
        expect(found[0]?.closest('[data-grid-handle]') ?? null).toBeNull()
        expect(found[0]?.querySelector('[data-grid-handle]') ?? null).toBeNull()
      }
      // it stands: it is not one of the notes that go away
      await settle(3_000)
      expect(hints(locale)).toHaveLength(1)
      for (const [index, zone] of [
        [1, ROOT_ZONE],
        [2, ROOT_ZONE],
        [0, 'c:first'],
      ] as const) {
        await choose(index, zone)
        expect(hints(locale), `${index} of ${zone}`).toEqual([])
      }
    },
    30_000,
  )

  it('not in the phone view, where a tile has no size; a tile can still be added', async () => {
    await openPage([grid(text('a'), text('b'))])
    await choose(0, 'g:items')
    expect(hints('en')).toHaveLength(1)
    const view = async (device: string) => {
      await click(editorWindow().querySelector(`[data-editor-device="${device}"]`))
      await settle(150)
    }
    await view('phone')
    expect(hints('en')).toEqual([])
    expect(
      everything()
        .flatMap((doc) => [...doc.querySelectorAll('button')])
        .filter((el) => el.textContent?.trim() === 'Add a tile'),
    ).toHaveLength(1)
    await view('desktop')
    expect(hints('en')).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- 6. a tile more

describe('6. a tile more, inside the grid', () => {
  const NAME: Record<Locale, string> = { en: 'Add a tile', 'zh-CN': '添加一格' }
  const controls = (locale: Locale = 'en') =>
    everything().flatMap((doc) =>
      [...doc.querySelectorAll<HTMLElement>('button, [role="button"]')].filter(
        (el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() === NAME[locale] && !el.closest('[hidden], [aria-hidden="true"]'),
      ),
    )
  const addTile = async (locale: Locale = 'en') => {
    const [control, more] = controls(locale)
    if (!control || more) throw new Error(`${controls(locale).length} controls "${NAME[locale]}" instead of one`)
    await click(control)
    await settle(200)
  }
  const threeTiles = () => grid(text('a'), text('b'), text('c'))

  it.each(['en', 'zh-CN'] as const)(
    'goes last when the grid is selected, after the tile when one is, one undo each (%s)',
    async (locale) => {
      await openPage([threeTiles(), text('outside')], locale)
      for (const [index, zone, at] of [
        [0, ROOT_ZONE, 3],
        [0, 'g:items', 1],
        [1, 'g:items', 2],
        [2, 'g:items', 3],
      ] as const) {
        await choose(index, zone)
        const before = structuredClone(content())
        await settle(350)
        const step = puckHistory().index
        await addTile(locale)
        const ids = tileIds()
        expect(ids).toHaveLength(4)
        expect(ids.filter((_, n) => n !== at)).toEqual(['a', 'b', 'c'])
        expect(new Set(ids).size).toBe(4)
        // it is on the canvas inside the grid, and the page around the grid is as it was
        expect(
          section(ids[at] as string)
            .parentElement?.closest('[data-puck-component]')
            ?.getAttribute('data-puck-component'),
        ).toBe('g')
        expect(pageIds()).toEqual(['g', 'outside'])
        expect(isValid()).toEqual([])
        await settle(350)
        // one step further, and the last one: after an undo Puck drops what could be redone, so the length alone says nothing
        const after = structuredClone(content())
        expect(puckHistory().index, 'undo steps').toBe(step + 1)
        expect(puckHistory().histories).toHaveLength(step + 2)
        await undo()
        expect(puckHistory().index, 'one undo').toBe(step)
        expect(content(), 'the page without that tile').toEqual(before)
        expect(puckHistory().histories[step + 1]?.state.data.content, 'what the undo took back').toEqual(after)
      }
    },
    40_000,
  )

  it('is there only for a grid and its tiles', async () => {
    await openPage([threeTiles(), text('outside')])
    await choose(0)
    expect(controls()).toHaveLength(1)
    await choose(1)
    expect(controls()).toEqual([])
    await choose(null)
    expect(controls()).toEqual([])
  })

  const filled = (room: number) => {
    const used = measurePageTree(page(threeTiles())).totalBlocks + 1
    const children = Array.from({ length: MAX_TOTAL_BLOCKS - used - room }, (_, n) => ({
      type: 'Icon',
      props: { id: `i${n}`, _v: 1, icon: 'box', size: 'sm', align: 'start' },
    }))
    const full = [threeTiles(), { type: 'Section', props: { ...FULL_BLOCK_REGISTRY.get('Section')?.defaults, id: 's', _v: 1, children } }]
    expect(measurePageTree(page(...full)).totalBlocks).toBe(MAX_TOTAL_BLOCKS - room)
    return full
  }

  it('adds nothing to a full page and says why', async () => {
    await openPage(filled(0))
    await choose(0, 'g:items')
    await addTile()
    expect(tileIds()).toEqual(['a', 'b', 'c'])
    expect(document.body.textContent).toContain(`at most ${MAX_TOTAL_BLOCKS}`)
  }, 120_000)

  it('is not offered to someone who may only look', async () => {
    await openPage([threeTiles(), text('outside')])
    await choose(0, 'g:items')
    expect(controls()).toHaveLength(1)
    await closeEditor()
    await openEditor({ page: page(threeTiles(), text('outside')), props: { canEdit: false } })
    for (const zone of [ROOT_ZONE, 'g:items']) {
      await choose(0, zone)
      expect(controls()).toEqual([])
    }
  })

  it('is not offered while someone else edits the page', async () => {
    await openPage([threeTiles(), text('outside')])
    await choose(0)
    expect(controls()).toHaveLength(1)
    await closeEditor()
    lock.mockResolvedValue({ ok: true, acquired: false, holderUserId: 'other', holderName: 'Lin', expiresAt: '2099-01-01T00:00:00Z' })
    await openPage([threeTiles(), text('outside')])
    await settle(300)
    await choose(0)
    expect(controls()).toEqual([])
  })

  const LIVE = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])'
  /** What a screen reader was told since this was called; a message inside a region that speaks itself counts once */
  const listen = (said: RegExp) => {
    const heard: string[] = []
    const seen = new Map<Element, string>()
    const look = (first = false) => {
      const speaking = everything().flatMap((doc) => [...doc.querySelectorAll(LIVE)].filter((el) => said.test(el.textContent ?? '')))
      for (const el of speaking.filter((el) => !speaking.some((other) => other !== el && el.contains(other)))) {
        const words = el.textContent ?? ''
        if (!first && seen.get(el) !== words) heard.push(words)
        seen.set(el, words)
      }
    }
    look(true)
    const watch = new MutationObserver(() => look())
    for (const doc of everything()) watch.observe(doc.body, { subtree: true, childList: true, characterData: true })
    return { heard, stop: () => watch.disconnect() }
  }

  it.each([
    ['en', /\badded\b/i],
    ['zh-CN', /已(?:加入|添加)/],
  ] as const)(
    'by keyboard says once that it was added, and keeps the focus there (%s)',
    async (locale, added) => {
      await openPage([threeTiles(), text('outside')], locale)
      for (const zone of [ROOT_ZONE, 'g:items']) {
        await choose(0, zone)
        const control = controls(locale)[0] as HTMLElement
        await act(async () => control.focus())
        const ear = listen(added)
        const before = tileIds()
        // Enter on a button is a click for the browser
        await act(async () => {
          control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
          control.click()
        })
        await settle(1_000)
        ear.stop()
        const fresh = tileIds().filter((id) => !before.includes(id))
        expect(fresh).toHaveLength(1)
        const at = canvas().activeElement
        expect(at && (controls(locale).includes(at as HTMLElement) || section(fresh[0] as string).contains(at)), 'the focus').toBe(true)
        expect(ear.heard, 'announced').toHaveLength(1)
        await undo()
      }
    },
    30_000,
  )

  it('keeps its keys to itself: Delete there deletes no tile', async () => {
    await openPage([threeTiles(), text('outside')])
    const key = async (target: HTMLElement, key: string) => {
      const View = (canvas().defaultView as Window & typeof globalThis).KeyboardEvent
      for (const type of ['keydown', 'keyup'])
        await act(async () => void target.dispatchEvent(new View(type, { key, code: key, bubbles: true, cancelable: true })))
      await settle(150)
    }
    for (const name of ['Delete', 'Backspace']) {
      await choose(0, 'g:items')
      const control = controls()[0] as HTMLElement
      await act(async () => control.focus())
      await key(control, name)
      expect(tileIds(), name).toEqual(['a', 'b', 'c'])
    }
    // the same key beside the button does delete it, so the keys above were real ones
    await choose(0, 'g:items')
    await key(canvas().body, 'Delete')
    expect(tileIds()).toEqual(['b', 'c'])
  })

  it('is drawn larger in a canvas that is shown smaller, so that a finger gets its 44 px', async () => {
    await openPage([threeTiles()])
    const view = canvas().defaultView as Window
    const frame = [...document.querySelectorAll('iframe')].find((el) => el.contentWindow === view) as HTMLElement
    // happy-dom has no such property; every browser has
    Object.defineProperty(view, 'frameElement', { value: frame, configurable: true })
    await choose(0)
    const scaleOf = (value: string) => Number.parseFloat(/scale\(([\d.]+)/.exec(value)?.[1] ?? value) || 1
    for (const shown of [0.5, 0.8]) {
      frame.getBoundingClientRect = () => new DOMRect(0, 0, view.innerWidth * shown, 600)
      await act(async () => void view.dispatchEvent(new (view as Window & typeof globalThis).Event('resize')))
      await settle(100)
      let drawn = shown
      for (let el: HTMLElement | null = controls()[0] as HTMLElement; el; el = el.parentElement)
        drawn *= scaleOf(el.style.zoom) * scaleOf(el.style.scale) * scaleOf(el.style.transform)
      expect(drawn, `in a canvas at ${shown}`).toBeGreaterThanOrEqual(0.99)
    }
  })

  it('the panels hold still while a section is dragged, and follow the selection after it', async () => {
    await openPage([threeTiles(), text('outside')])
    const panels = () => {
      const { leftSideBarVisible, rightSideBarVisible } = store().state.ui
      return { library: leftSideBarVisible, settings: rightSideBarVisible }
    }
    // what Puck does when a section that is not the selected one is picked up
    const pickUp = async () => {
      await dispatch({ type: 'setUi', ui: { itemSelector: null, isDragging: true } })
      await settle(150)
    }
    await choose(0, 'g:items')
    expect(panels()).toEqual({ library: false, settings: true })
    await pickUp()
    expect(panels(), 'while it is dragged').toEqual({ library: false, settings: true })
    await dispatch({ type: 'setUi', ui: { isDragging: false } })
    await settle(150)
    expect(panels().settings, 'nothing is selected').toBe(false)

    await click(editorWindow().querySelector('[data-editor-tool="add"]'))
    await settle(150)
    expect(panels().library).toBe(true)
    await dispatch({ type: 'setUi', ui: { isDragging: true } })
    await choose(1, 'g:items')
    expect(panels(), 'while it is dragged from the library').toEqual({ library: true, settings: false })
    await dispatch({ type: 'setUi', ui: { isDragging: false } })
    await settle(150)
    expect(panels(), 'after the drop').toEqual({ library: false, settings: true })
  })

  describe('a click in the library', () => {
    const addFromLibrary = async (type: string) => {
      const add = editorWindow().querySelector('[data-editor-tool="add"]')
      if (add?.getAttribute('aria-pressed') !== 'true') await click(add)
      await settle(100)
      await click(editorWindow().querySelector(`[data-section-card="${type}"] [role="button"]`))
      await settle(200)
    }

    it('with a tile selected puts the section after that tile, inside the grid, as one undo step', async () => {
      await openPage([threeTiles(), text('outside')])
      for (const index of [0, 1, 2]) {
        await choose(index, 'g:items')
        await addFromLibrary('RichText')
        expect(pageIds(), 'nothing new beside the grid').toEqual(['g', 'outside'])
        expect(tiles()[index + 1]?.type).toBe('RichText')
        expect(tiles()).toHaveLength(4)
        expect(isValid()).toEqual([])
        await undo()
        expect(tileIds()).toEqual(['a', 'b', 'c'])
      }
    }, 30_000)

    it('with the grid itself, or a section beside it, still puts it on the page', async () => {
      await openPage([threeTiles(), text('outside'), text('end')])
      for (const index of [0, 1]) {
        await choose(index)
        await addFromLibrary('Faq')
        expect(tileIds()).toEqual(['a', 'b', 'c'])
        expect(content()[index + 1]?.type).toBe('Faq')
        await undo()
      }
    }, 30_000)

    it('never builds deeper than a page may be', async () => {
      const area = (id: string, ...children: Block[]): Block => ({
        type: 'Section',
        props: { ...FULL_BLOCK_REGISTRY.get('Section')?.defaults, id, _v: 1, children },
      })
      // page > area > area > grid > tile: four deep, and a card with parts of its own would be the fifth
      await openPage([area('one', area('two', threeTiles()))])
      await choose(0, 'g:items')
      await addFromLibrary('Section')
      expect(isValid()).toEqual([])
      expect(measurePageTree(page(...content()) as unknown as PageData).maxDepth).toBeLessThanOrEqual(4)
    })
  })
})
