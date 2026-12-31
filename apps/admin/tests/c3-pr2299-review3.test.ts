// @vitest-environment happy-dom
// PR #2299, review round 3. T1: reading the newest style again shows the look that is stored, not only its colours. T2: a click
// beside the words opens the words of that place or none, never their neighbour. T3: a look that was stored leaves no word
// about a colour that was refused before it. T4: no line break is stored that nobody can see.
// U1: nothing that comes or goes in the panel moves the colour that is being picked.
// X1: the sheet of a tablet keeps its height while colours are picked. X2: the advice about a colour that is hard to read names the
// way that ends in a readable one.
// All but T2 and T4 run on the real server functions, routes and tables, with one more look or colour stored the way another tab does.
import { MESSAGES } from '@platform/i18n'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import looks from '@/app/editor/one-click-theme/en.json'
import copy from '@/app/editor/window-messages/en.json'
import zhCopy from '@/app/editor/window-messages/zh-CN.json'
import { hero, pageOf, section } from './c3-pr2299-review1-box.ts'
import {
  ACCENT,
  asPlatform,
  closeDb,
  MAIN,
  newShop,
  onCanvas,
  openDb,
  openShop,
  PREVIEW_FRAME,
  painted,
  pick,
  preview,
  type Shop,
  serveRoutes,
  showLooks,
  storedTheme,
  swatches,
  tokensOf,
  words,
} from './c3-pr2299-review1-shop.ts'
import { calls, counted, endPauses, hold, isHeld, letGo, pass, stoppedPauses } from './c3-pr2299-review2-doors.ts'
import { click, closeEditor, content, loadParts, openEditor, settle, tool, until } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), offline: false }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { counted } = await import('./c3-pr2299-review2-doors.ts')
  return {
    ...real,
    saveDraftAction: async () => ({ ok: true, draftVersion: 8 }),
    loadThemeAction: (...args: []) => counted(() => real.loadThemeAction(...args)),
    themeEditAction: (...args: [unknown, unknown]) => counted(() => real.themeEditAction(...args)),
    saveThemeAction: (...args: Parameters<typeof real.saveThemeAction>) =>
      counted(async () => {
        if (env.offline) throw new Error('offline')
        return real.saveThemeAction(...args)
      }),
  }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
// the list of sections to add is most of what the window draws, and has nothing to do with any of this
vi.mock('@/editor/section-library', async (original) => ({ ...(await original<object>()), SectionAddPanel: () => null }))

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
beforeEach(() => {
  env.offline = false
})
afterEach(async () => {
  letGo()
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(closeDb)

describe('the style of the site', () => {
  const LOOK = 'lighting-studio'
  const OTHER_LOOK = 'furniture-warm'
  const THIRD_LOOK = 'lighting-industrial'
  const PICKED = '#7a1f3d'
  const THEIRS = '#1e3a8a'
  type Style = { id: string; overrides?: { color: { primary: string } } }
  const main = (id: string) => tokensOf(id).color.primary.toLowerCase()
  /** The colour of the page itself: no choice of a main colour touches it, so it says which look is drawn */
  const paper = (id: string) => tokensOf(id).color.background.toLowerCase()
  const paperOnCanvas = () =>
    [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)]
      .flatMap((doc) => [...(doc?.querySelectorAll<HTMLElement>('.editor-canvas-root, .ec-page') ?? [])])
      .map((element) => element.style.getPropertyValue('--color-bg').toLowerCase())
      .find(Boolean)

  beforeEach(async () => {
    await serveRoutes()
    const serve = globalThis.fetch as unknown as (path: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      counted(async () => {
        if (init?.method !== 'PUT') return serve(path, init)
        await pass('look')
        return env.offline ? Response.json({ code: 'internal' }, { status: 500 }) : serve(path, init)
      }),
    )
    const pauses = stoppedPauses()
    vi.stubGlobal('setTimeout', pauses.setTimeout)
    vi.stubGlobal('clearTimeout', pauses.clearTimeout)
  })

  /** What another tab stores */
  const store = (shop: Shop, style: Style) =>
    asPlatform("UPDATE site SET settings = jsonb_set(settings, '{theme}', $2::jsonb) WHERE id = $1", [shop.siteId, JSON.stringify(style)])
  /** No pause is left and no call is on its way, and it stays like that while the window draws what came of it */
  const quiet = async () => {
    const end = Date.now() + 15_000
    for (let still = 0, seen = -1; still < 5; await settle(10)) {
      if (Date.now() > end) throw new Error('the window never came to rest')
      let paused = false
      await act(async () => {
        paused = endPauses()
      })
      still = paused || calls.open > 0 || calls.moves !== seen ? 0 : still + 1
      seen = calls.moves
    }
  }
  const openWith = async (slug: string, options: Parameters<typeof openShop>[1] = {}, look = LOOK) => {
    const shop = await newShop(slug)
    env.session = shop.owner
    await store(shop, { id: look })
    await openShop(shop, options)
    await showLooks()
    await quiet()
    return shop
  }
  const besideColours = () => document.querySelector('[data-editor-custom-colors] [role="status"]')?.textContent ?? ''
  const besideLooks = () => document.querySelector('[data-one-click-theme] [aria-live]')?.textContent ?? ''
  const inUse = () => [...document.querySelectorAll('[data-theme-id][aria-pressed="true"]')].map((button) => button.getAttribute('data-theme-id'))
  const pickColour = async () => {
    await pick(MAIN, PICKED)
    await quiet()
  }
  const chooseLook = async (id: string) => {
    await click(document.querySelector(`[data-theme-id="${id}"]`))
    await quiet()
    const yes = document.querySelector('[data-look-question] button')
    if (!yes) return
    await click(yes)
    await quiet()
  }

  it.each<[string, Style]>([
    ['another look', { id: OTHER_LOOK }],
    ['another look with a colour of its own', { id: OTHER_LOOK, overrides: { color: { primary: THEIRS } } }],
  ])(
    'T1: is shown as it is stored after "Reload latest style": %s',
    async (_name, theirs) => {
      const shop = await openWith(`reload-${theirs.overrides ? 'own' : 'plain'}`)
      await store(shop, theirs)
      await pickColour()
      expect(besideColours()).toContain(words.themeConflict)
      const again = [...document.querySelectorAll('[data-editor-custom-colors] button')].find((button) => button.textContent === words.themeReload)
      await click(again)
      await quiet()

      const primary = theirs.overrides?.color.primary ?? main(theirs.id)
      expect(paper(theirs.id)).not.toBe(paper(LOOK))
      expect({ canvas: onCanvas(), paper: paperOnCanvas(), swatch: painted(MAIN), inUse: inUse() }).toEqual({
        canvas: primary,
        paper: paper(theirs.id),
        swatch: primary,
        inUse: theirs.overrides ? [] : [theirs.id],
      })
      expect(besideColours()).toBe('')
      expect((await preview()).primary).toBe(primary)
      const page = document.querySelector(PREVIEW_FRAME)?.getAttribute('srcdoc') ?? ''
      expect(/--color-bg:\s*(#[0-9a-fA-F]{6})/.exec(page)?.[1]?.toLowerCase()).toBe(paper(theirs.id))
      // looking at it has stored nothing
      expect(await storedTheme(shop)).toEqual(theirs)
    },
    60_000,
  )

  it('T3: a colour that somebody else came before is not spoken of any more once a look is stored', async () => {
    const shop = await openWith('look-after-conflict')
    await store(shop, { id: LOOK, overrides: { color: { primary: THEIRS } } })
    await pickColour()
    expect(besideColours()).toContain(words.themeConflict)
    // the first tap shows what the other one stored, the second takes the look
    await chooseLook(OTHER_LOOK)
    if ((await storedTheme(shop)).id !== OTHER_LOOK) await chooseLook(OTHER_LOOK)
    expect((await storedTheme(shop)).id).toBe(OTHER_LOOK)
    expect(besideLooks()).toContain(looks.done.split('{name}')[0])
    expect(besideColours()).toBe('')
    const { primary, says } = await preview()
    expect(primary).toBe(main(OTHER_LOOK))
    expect(says).not.toContain(copy.colourNotPreviewed)
  }, 60_000)

  it('T3: nor is a colour that could not be stored', async () => {
    const shop = await openWith('look-after-failure')
    env.offline = true
    await pickColour()
    expect(besideColours()).toContain(words.themeSaveFailed)
    env.offline = false
    await chooseLook(THIRD_LOOK)
    expect(await storedTheme(shop)).toEqual({ id: THIRD_LOOK })
    expect(besideLooks()).toContain(looks.done.split('{name}')[0])
    expect(besideColours()).toBe('')
    const { primary, says } = await preview()
    expect(primary).toBe(main(THIRD_LOOK))
    expect(says).not.toContain(copy.colourNotPreviewed)
  }, 60_000)

  /** Everything that stands before the swatch in the panel with the colours and the looks, in order */
  const above = () => {
    const swatch = swatches()[MAIN] as HTMLElement
    let panel = swatch.parentElement
    while (panel && !panel.querySelector('[data-one-click-theme]')) panel = panel.parentElement
    if (!panel) throw new Error('the colours and the looks are not in one panel')
    return [...panel.querySelectorAll('*')]
      .filter((element) => !element.contains(swatch) && element.compareDocumentPosition(swatch) & Node.DOCUMENT_POSITION_FOLLOWING)
      .map((element) => `${element.tagName} ${element.textContent}`)
  }

  it.each([
    ['the panel', 1440],
    ['the sheet of a tablet', 900],
  ])(
    'U1: nothing that a choice brings or takes away stands before the colour that is being picked, in %s',
    async (_name, width) => {
      const shop = await openWith(`still-${width}`, { width })
      const ownLook = () => document.querySelector('[data-own-look]')
      const open = () => swatches()[MAIN]?.getAttribute('aria-expanded')
      expect(ownLook()).toBeNull()
      const start = above()

      await pick(MAIN, PICKED)
      expect([open(), ownLook() !== null, besideColours()]).toEqual(['true', true, words.themeSaving])
      expect(above()).toEqual(start)

      await quiet()
      expect([open(), besideColours()]).toEqual(['true', words.themeSaved])
      expect(above()).toEqual(start)

      env.offline = true
      await pick(MAIN, THEIRS)
      await quiet()
      expect([open(), besideColours()]).toEqual(['true', words.themeSaveFailed])
      expect(above()).toEqual(start)

      env.offline = false
      await chooseLook(OTHER_LOOK)
      expect((await storedTheme(shop)).id).toBe(OTHER_LOOK)
      expect([ownLook(), besideLooks().includes(looks.done.split('{name}')[0] as string)]).toEqual([null, true])
      expect(above()).toEqual(start)
    },
    60_000,
  )

  describe('X1: on a tablet', () => {
    const sheet = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"][data-state="open"]') as HTMLElement
    // happy-dom has no layout, so this reads what decides the height: the style and the classes that hold in every state
    const sizes = (kind: 'h' | 'max-h') => [
      ...[...sheet().classList].flatMap((name) => new RegExp(`^${kind}-\\[(.+)\\]$`).exec(name)?.[1] ?? []),
      ...[kind === 'h' ? sheet().style.height : sheet().style.maxHeight].filter(Boolean),
    ]

    it('the sheet with the colours has one height, whatever a choice brings, and what is in it scrolls', async () => {
      await openWith('sheet-height', { width: 900 })
      const isStill = () => {
        expect(sizes('h')).toEqual(['85dvh'])
        const body = [...sheet().children].find((part) => part.contains(swatches()[MAIN] as HTMLElement))
        expect([...(body?.classList ?? [])]).toEqual(expect.arrayContaining(['min-h-0', 'flex-1', 'overflow-y-auto']))
        expect([...sheet().classList]).toEqual(expect.arrayContaining(['flex', 'flex-col', 'bottom-0']))
      }
      isStill()
      await pickColour()
      expect(besideColours()).toBe(words.themeSaved)
      isStill()
    }, 60_000)

    it.each([
      ['add', '50dvh'],
      ['templates', '85dvh'],
      ['motion', '85dvh'],
      ['pages', '85dvh'],
    ])(
      'the sheet of the tool "%s" is as high as what is in it, up to %s',
      async (name, limit) => {
        await openEditor({ page: pageOf(hero), width: 900 })
        await tool(name)
        await quiet()
        expect(sheet()).not.toBeNull()
        expect({ height: sizes('h'), limit: sizes('max-h') }).toEqual({ height: [], limit: [limit] })
      },
      20_000,
    )
  })

  describe('X2: the advice about a colour that is hard to read', () => {
    /** The text on both of its colours is dark; on those of LOOK it is white */
    const DARK_TEXT = 'lighting-industrial'
    const light = '#fde68a'
    const advice = (locale: 'en' | 'zh-CN', way: 'colourDarker' | 'colourLighter', key: 'themeColorPrimary' | 'themeColorAccent') =>
      (locale === 'en' ? copy : zhCopy)[way].replace('{name}', MESSAGES[locale].editor[key])
    const open = (slug: string, locale: 'en' | 'zh-CN', look: string) =>
      openWith(`${slug}-${locale.toLowerCase()}`, { locale, props: { uiLocale: locale } }, look)

    it.each([
      ['en', MAIN, 'themeColorPrimary'],
      ['en', ACCENT, 'themeColorAccent'],
      ['zh-CN', MAIN, 'themeColorPrimary'],
      ['zh-CN', ACCENT, 'themeColorAccent'],
    ] as const)(
      'is a lighter one for black and nearly black under dark text: %s, swatch %i',
      async (locale, at, key) => {
        const shop = await open(`dark-text-${at}`, locale, DARK_TEXT)
        for (const dark of ['#000000', '#171002']) {
          await pick(at, dark)
          await quiet()
          expect([dark, besideColours()]).toEqual([dark, advice(locale, 'colourLighter', key)])
          // and that is true: a light one is stored
          await pick(at, light)
          await quiet()
          expect(besideColours()).toBe(MESSAGES[locale].editor.themeSaved)
        }
        expect(await storedTheme(shop)).toEqual({ id: DARK_TEXT, overrides: { color: { [at === MAIN ? 'primary' : 'accent']: light } } })
      },
      60_000,
    )

    it.each(['en', 'zh-CN'] as const)(
      'is a darker one for a light colour under white text: %s',
      async (locale) => {
        const shop = await open('white-text', locale, LOOK)
        await pick(MAIN, light)
        await quiet()
        expect(besideColours()).toBe(advice(locale, 'colourDarker', 'themeColorPrimary'))
        await pick(ACCENT, light)
        await quiet()
        expect(besideColours()).toBe(advice(locale, 'colourDarker', 'themeColorAccent'))
        expect(await storedTheme(shop)).toEqual({ id: LOOK })
      },
      60_000,
    )

    it('goes by the look the site has, when the one the colour was picked for could not be stored', async () => {
      const shop = await openWith('look-refused', {}, DARK_TEXT)
      env.offline = true
      hold('look')
      await click(document.querySelector(`[data-theme-id="${LOOK}"]`))
      await until(isHeld, 'the look on its way', 15_000)
      await pick(MAIN, '#171002')
      expect(besideColours()).toBe(words.themeSaving)
      letGo()
      await quiet()
      expect(besideLooks()).toContain(looks.failed)
      expect(besideColours()).toBe(advice('en', 'colourLighter', 'themeColorPrimary'))
      expect(await storedTheme(shop)).toEqual({ id: DARK_TEXT })
    }, 60_000)
  })
})

describe('words on the canvas', () => {
  // no server is asked for anything here
  beforeEach(() => {
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }))
  })
  type Piece = { text: string; bold?: boolean }
  const canvas = () =>
    [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)]
      .map((doc) => doc?.querySelector<HTMLElement>('[data-puck-component="text"]'))
      .find(Boolean) as HTMLElement
  const typing = () => canvas().querySelector<HTMLElement>('[data-ec-typing]')
  const paragraph = () => canvas().querySelector('p') as HTMLElement
  const open = async (children: Piece[]) => {
    await openEditor({ page: pageOf(hero, section('RichText', 'text', { blocks: [{ type: 'p', children }] })) })
    await until(() => Boolean(canvas()?.textContent?.includes('alpha')), 'drawing the text')
  }
  const stored = () => (content()[1]?.props.content as { blocks: { children: Piece[] }[] }).blocks[0]?.children
  /**
   * A click. happy-dom has no layout, so the one thing that is said for it is where a browser finds the cursor at that place:
   * in a text, or, on a line without words, in the paragraph itself, counted in its child nodes.
   */
  const clickAt = async (target: Element, offsetNode: Node, offset: number) => {
    Object.assign(target.ownerDocument, { caretPositionFromPoint: () => ({ offsetNode, offset }) })
    const { MouseEvent: Click } = target.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent }
    await act(async () => target.dispatchEvent(new Click('click', { bubbles: true, cancelable: true })))
    await settle()
  }
  const lineBreaks = () => [...paragraph().childNodes].flatMap((node, at) => (node.nodeName === 'BR' ? [at] : []))

  it.each<[string, Piece[], number]>([
    ['behind a bold word', [{ text: 'alpha ' }, { text: 'BOLD', bold: true }, { text: ' gamma\n\ndelta' }], 2],
    ['before a bold word', [{ text: 'alpha\n\nbeta ' }, { text: 'BOLD', bold: true }, { text: ' delta' }], 0],
    ['between two bold words', [{ text: 'alpha ' }, { text: 'BOLD', bold: true }, { text: ' b\n\nc ' }, { text: 'BOLD', bold: true }, { text: ' delta' }], 2],
  ])(
    'T2: a click on an empty line opens the words around it or none, never their neighbour: %s',
    async (_name, children, at) => {
      await open(children)
      const [, second] = lineBreaks()
      expect(lineBreaks()).toHaveLength(2)
      // the cursor of an empty line stands between its two breaks
      await clickAt(paragraph(), paragraph(), second as number)
      expect([undefined, children[at]?.text.replaceAll('\n', '')]).toContain(typing()?.textContent)
      expect(stored()).toEqual(children)
    },
    20_000,
  )

  /** Types over the piece that begins with `from`: what the browser leaves in the field, then Enter */
  const leave = async (from: string, change: (field: HTMLElement) => void) => {
    const node = [...paragraph().childNodes].find((each) => each.nodeType === 3 && each.textContent?.startsWith(from))
    if (!node) throw new Error(`"${from}" is not on the page`)
    await clickAt(paragraph(), node, 1)
    const field = typing()
    if (!field) throw new Error('nothing to type in')
    const { KeyboardEvent: Key } = field.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }
    await act(async () => {
      change(field)
      field.dispatchEvent(new Key('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await settle()
  }
  /** Backspace over the last line: its text is gone, and most browsers put a break there to hold the cursor */
  const emptyLastLine = (held: boolean) => (field: HTMLElement) => {
    field.lastChild?.remove()
    if (held) field.append(field.ownerDocument.createElement('br'))
  }

  it.each<[string, string, boolean, string]>([
    ['two lines, the cursor held by a break', 'alpha\nbeta', true, 'alpha'],
    ['two lines, no break for the cursor', 'alpha\nbeta', false, 'alpha'],
    ['three lines', 'alpha\nbeta\ngamma', true, 'alpha\nbeta'],
  ])(
    'T4: a last line that was emptied leaves no break behind: %s',
    async (_name, text, held, left) => {
      await open([{ text }])
      await leave('alpha', emptyLastLine(held))
      expect(stored()).toEqual([{ text: left }])
    },
    20_000,
  )

  it('T4: a break between words stays, also when it is the last thing before a bold word', async () => {
    const bold = { text: 'BOLD', bold: true }
    await open([{ text: 'alpha\nbeta\n' }, bold])
    await leave('alpha', (field) => {
      ;(field.firstChild as Text).data = 'alphaX'
    })
    expect(stored()).toEqual([{ text: 'alphaX\nbeta\n' }, bold])
  }, 20_000)
})
