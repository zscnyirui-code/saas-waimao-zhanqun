// @vitest-environment happy-dom
// PR #2299, the tools of the easy editor: the strip of popular sections adds as the library does, and on a tablet the same tools
// open in the sheet the rest of the admin uses. Real EditorClient, real Puck, real library; the server is replaced.
// happy-dom has no layout: sizes are read from the class names, and dragging out of the sheet is for the browser test.
import { MESSAGES } from '@platform/i18n'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/editor/window-messages/en.json'
import zhCN from '@/app/editor/window-messages/zh-CN.json'
import { MAX_TOTAL_BLOCKS } from '@/editor/dnd-guards'
import { sectionName } from '@/editor/section-catalog'
import {
  type Block,
  click,
  closeEditor,
  content,
  dispatch,
  editorWindow,
  loadParts,
  openEditor,
  select,
  settle,
  store,
  tool,
  until,
} from './c3-pr2299-window.ts'

const look = vi.hoisted(() => {
  const view = {
    ok: true,
    persisted: true,
    siteId: '11111111-1111-4111-8111-111111111111',
    themeId: 'lighting-industrial',
    updatedAt: 't1',
    canEdit: true,
    overrides: {},
    fonts: { heading: 'inter', body: 'inter' },
    contrast: [],
    colors: { primary: '#123456', accent: '#654321', background: '#ffffff', surface: '#ffffff', text: '#111111', textMuted: '#333333', onPrimary: '#ffffff' },
  }
  return { view }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({
  saveDraftAction: async () => ({ ok: true, draftVersion: 8 }),
  previewAction: vi.fn(),
  publishAction: vi.fn(),
  loadThemeAction: async () => look.view,
  themeEditAction: async (overrides: object, edit: object) => ({ ...look.view, overrides: { ...overrides, ...edit } }),
  saveThemeAction: async (_site: string, overrides: object) => ({ ...look.view, overrides, updatedAt: 't2' }),
}))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: async () => ({ ok: false }) }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

const hero = (id: string) => ({ type: 'Hero', props: { id, headline: 'Lamps', align: 'start', media: { kind: 'none' } } })
const strip = (id: string) => ({ type: 'FeatureStrip', props: { id, items: [{ title: 'IP66', text: 'Housing' }] } })
const icon = (id: string) => ({ type: 'Icon', props: { id, icon: 'box', size: 'sm', align: 'start' } })
const form = (id: string) => ({ type: 'InquiryForm', props: { id, fields: [], turnstile: true } })
const page = (...blocks: Block[]) => ({ root: { props: { title: 'Home' } }, content: blocks })

const types = () => content().map((block) => block.type)
const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter((dialog) => dialog.getAttribute('data-state') !== 'closed')
/** On a tablet the tools are in a sheet. Puck may keep its own hidden copy of them in the side bar, which nobody can use. */
const tools = (): ParentNode => dialogs()[0] ?? document
const quick = (type: string) => tools().querySelector<HTMLElement>(`[data-quick-add="${type}"]`)
const card = (type: string) => tools().querySelector<HTMLElement>(`[data-section-card="${type}"] [role="button"]`)
const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.textContent ?? '').join('\n')
const swatches = () => [...tools().querySelectorAll<HTMLElement>('[data-color-swatch-trigger]')]
/** The control beside a colour, for a mouse, a finger and Radix alike */
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => {
    const at = { bubbles: true, cancelable: true, button: 0 }
    element.dispatchEvent(new PointerEvent('pointerdown', at))
    element.dispatchEvent(new MouseEvent('mousedown', at))
    element.dispatchEvent(new PointerEvent('pointerup', at))
    element.dispatchEvent(new MouseEvent('mouseup', at))
    ;(element as HTMLElement).click()
  })
  await settle()
}
const presses = (element: Element, key: string) =>
  act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }))
    element.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true, cancelable: true }))
  })

beforeAll(loadParts, 60_000)
beforeEach(() => {
  vi.stubGlobal('fetch', async () => Response.json({ siteId: look.view.siteId, themeId: look.view.themeId, overrides: {}, updatedAt: 't1', canEdit: true }))
})
afterEach(async () => {
  await closeEditor()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const openAdd = async (blocks: Block[], width = 1440) => {
  await openEditor({ page: page(...blocks), width })
  if (width < 1024) await tool('add')
  await until(() => card('FeatureStrip') !== null && quick('FeatureStrip') !== null, 'opening the library')
}

describe('the strip of popular sections', () => {
  const PAGE = [hero('h'), strip('a'), icon('b'), form('f')]

  it('puts a section where the library puts it, whatever is selected', async () => {
    await openAdd(PAGE)
    const popular = [...document.querySelectorAll('[data-quick-add]')].map((button) => String(button.getAttribute('data-quick-add')))
    expect(popular.length).toBeGreaterThanOrEqual(3)
    const start = structuredClone(store().state.data)
    const added = async (button: (type: string) => HTMLElement | null, type: string, selected: number | null) => {
      await dispatch({ type: 'setData', data: structuredClone(start) })
      await select(selected)
      await click(button(type))
      await settle()
      return types().join(' ')
    }
    const wrong: string[] = []
    for (const selected of [null, 1])
      for (const type of popular) {
        const library = await added(card, type, selected)
        const fromStrip = await added(quick, type, selected)
        if (library !== fromStrip) wrong.push(`${type} with ${selected === null ? 'nothing' : PAGE[selected]?.type} selected: ${fromStrip}, not ${library}`)
      }
    expect(wrong).toEqual([])
  }, 60_000)

  /** The plus on the lower edge of a section, drawn in the canvas */
  const plus = (id: string) =>
    [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)]
      .map((doc) => doc?.querySelector<HTMLElement>(`[data-section-plus="${id}"]`))
      .find(Boolean)

  it('uses the place the merchant chose with the plus, and goes on behind what was just added', async () => {
    await openAdd([hero('h'), strip('a'), icon('b')])
    await select(1)
    await until(() => Boolean(plus('a')), 'drawing the plus')
    await click(plus('a'))
    await settle()
    expect(document.querySelector('[data-insert-place]')?.textContent).toBe(`It goes right after: ${sectionName('FeatureStrip', 'en')}`)
    // something else in between, so that the place does not come from the selection
    await dispatch({ type: 'setUi', ui: { itemSelector: { index: 2, zone: 'root:default-zone' } } })
    await tool('add')
    await dispatch({ type: 'setUi', ui: { leftSideBarVisible: true, plugin: { current: 'add' } } })
    await select(1)
    await click(plus('a'))
    await dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: 'root:default-zone' } } })
    await click(quick('RichText'))
    await settle()
    expect(types()).toEqual(['Hero', 'FeatureStrip', 'RichText', 'Icon'])
    await click(quick('Faq'))
    await settle()
    expect(types()).toEqual(['Hero', 'FeatureStrip', 'RichText', 'Faq', 'Icon'])
  }, 30_000)

  it('adds nothing to a full page, and says it in the words of the library', async () => {
    const children = Array.from({ length: MAX_TOTAL_BLOCKS - 1 }, (_, n) => icon(`i${n}`))
    await openAdd([{ type: 'Section', props: { id: 's', background: 'default', width: 'container', padding: 'normal', children } }])
    await click(quick('RichText'))
    await settle()
    expect(types()).toEqual(['Section'])
    expect(toasts()).toContain(`This page is full: it holds at most ${MAX_TOTAL_BLOCKS} parts. Delete some first.`)
  }, 60_000)

  it('is one step back with undo', async () => {
    await openAdd([hero('h')])
    await click(quick('RichText'))
    await settle(400)
    expect(types()).toEqual(['Hero', 'RichText'])
    await click(editorWindow().querySelector('[data-editor-undo]'))
    expect(types()).toEqual(['Hero'])
  })

  /** Gives the strip a size, so that it has something to scroll: cards of 168, a view of 300 */
  const withLayout = () => {
    const sized = (name: 'offsetWidth' | 'offsetLeft', of: (at: number, element: HTMLElement) => number | null) => {
      const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
      vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
        const slide = this.querySelector(':scope > [data-quick-add]') ? [...(this.parentElement?.children ?? [])].indexOf(this) : -1
        return of(slide, this) ?? (before?.get?.call(this) as number)
      })
    }
    sized('offsetWidth', (at, element) => (at >= 0 ? 160 : element.querySelector('[data-quick-add]') ? 300 : null))
    sized('offsetLeft', (at) => (at >= 0 ? at * 168 : null))
    // a browser says 0px where happy-dom says nothing
    const styleOf = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = styleOf(element, pseudo)
      const read = style.getPropertyValue.bind(style)
      style.getPropertyValue = (name) => read(name) || (name.startsWith('margin-') ? '0px' : '')
      return style
    })
  }
  const track = () => quick('RichText')?.parentElement?.parentElement as HTMLElement
  const scrolled = () => {
    const [, x = '0'] = /translate(?:3d|X)?\((-?[\d.]+)px/.exec(track().style.transform) ?? []
    return Math.round(Number(x))
  }
  const arrows = () => {
    const region = track().closest('section, [role="region"], [data-embla-carousel]') as HTMLElement
    return [...region.querySelectorAll<HTMLButtonElement>('button:not([data-quick-add])')]
  }

  it('moves with its arrows and with the arrow keys', async () => {
    withLayout()
    await openAdd([hero('h')])
    const [back, on] = arrows()
    expect(back?.disabled).toBe(true)
    await click(on)
    await until(() => scrolled() < -100, 'scrolling with the arrow', 2_000)
    expect(back?.disabled).toBe(false)
    await click(back)
    await until(() => scrolled() === 0, 'scrolling back', 2_000)

    const first = document.querySelector('[data-quick-add]') as HTMLElement
    await act(async () => first.focus())
    await presses(first, 'ArrowRight')
    await until(
      () => scrolled() < -100 || (document.activeElement !== first && document.activeElement?.matches('[data-quick-add]') === true),
      'moving with the key',
      2_000,
    )
  }, 20_000)

  it('jumps instead of gliding for someone who asked for less motion', async () => {
    const real = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      if (!query.includes('prefers-reduced-motion')) return real(query)
      return Object.assign(new EventTarget(), {
        matches: query.includes('reduce') && !query.includes('no-preference'),
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
      }) as unknown as MediaQueryList
    })
    withLayout()
    await openAdd([hero('h')])
    const seen = new Set<number>()
    await click(arrows()[1])
    for (let n = 0; n < 20; n++) {
      seen.add(scrolled())
      await settle(16)
    }
    // where it was, and where it went: nothing in between
    expect([...seen].filter((x) => x !== 0)).toHaveLength(1)
  }, 20_000)
})

// ---------------------------------------------------------------- on a tablet

describe.each([768, 1023])('at a width of %i', (width) => {
  it('has a way back from the advanced editor with one press', async () => {
    await openEditor({ page: page(hero('h')), width })
    await click(editorWindow().querySelector('[data-editor-advanced]'))
    await settle()
    expect(document.querySelector('[data-editor-window]')).toBeNull()
    const back = [...document.querySelectorAll('button')].filter((button) => button.textContent?.trim() === en.simple)
    expect(back).toHaveLength(1)
    await click(back[0])
    await settle()
    expect(document.querySelector('[data-editor-window]')).not.toBeNull()
  })

  it('opens each tool in the sheet of the admin, which closes again', async () => {
    await openEditor({ page: page(hero('h')), width })
    for (const [name, title] of [
      ['add', en.add],
      ['style', en.style],
      ['pages', en.pages],
      ['motion', en.motion],
    ] as const) {
      await tool(name)
      await until(() => dialogs().length === 1, `opening ${name}`)
      const [sheet] = dialogs() as [HTMLElement]
      expect(sheet.getAttribute('data-slot')).toBe('sheet-content')
      // its colours are those of the editor
      expect(sheet.closest('[data-editor-portal]')).not.toBeNull()
      expect(document.getElementById(sheet.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(title)
      const close = [...sheet.querySelectorAll('button')].filter(
        (button) => (button.getAttribute('aria-label') ?? button.textContent)?.trim() === en.closePanel,
      )
      expect(close).toHaveLength(1)
      await click(close[0])
      await until(() => dialogs().length === 0, `closing ${name}`)
    }
  }, 30_000)

  it('adds the section that is tapped in the sheet, from the library and from the strip', async () => {
    await openAdd([hero('h'), form('f')], width)
    expect(card('FeatureStrip')?.closest('[role="dialog"]')).not.toBeNull()
    await press(card('FeatureStrip'))
    expect(types()).toEqual(['Hero', 'FeatureStrip', 'InquiryForm'])
    if (!quick('RichText')) await tool('add')
    await until(() => quick('RichText') !== null, 'opening the strip again')
    await press(quick('RichText'))
    expect(types().filter((type) => type === 'RichText')).toHaveLength(1)
    expect(types().at(-1)).toBe('InquiryForm')
  }, 30_000)

  it('can choose a colour in the sheet: the picker is in reach, and closing it leaves the sheet open', async () => {
    await openEditor({ page: page(hero('h')), width })
    await tool('style')
    await until(() => swatches().length > 0, 'showing the colours')
    const [swatch] = swatches() as [HTMLElement]
    expect(swatch.closest('[role="dialog"]')).not.toBeNull()
    await press(swatch)
    const picker = document.querySelector<HTMLElement>('.react-colorful')
    expect(picker).not.toBeNull()
    expect(picker?.closest('[inert], [aria-hidden="true"]')).toBeNull()
    expect(picker?.closest('[data-editor-portal]')).not.toBeNull()
    // the sheet keeps the focus to itself: it must let the picker have it
    const hex = picker?.closest('[role="dialog"]')?.querySelector('input') as HTMLInputElement
    await act(async () => hex.focus())
    await settle()
    expect(document.activeElement).toBe(hex)
    await press(hex)
    expect(document.querySelector('.react-colorful')).not.toBeNull()
    await presses(hex, 'Escape')
    await until(() => document.querySelector('.react-colorful') === null, 'closing the picker')
    expect(swatches()).not.toHaveLength(0)
    expect(dialogs()).toHaveLength(1)
  }, 30_000)
})

// ---------------------------------------------------------------- words and sizes

/** What this change adds to the window, by where it is */
const NEW_PARTS = {
  'the strip of popular sections': '[data-quick-add-carousel]',
  'the colours of the site': '[data-editor-custom-colors]',
  'the box for formatted text': '[data-inspector-richtext]',
  'the number of sections': '[data-page-section-count]',
} as const

const openNewParts = async (locale: 'en' | 'zh-CN') => {
  await openEditor({
    page: page(hero('h'), { type: 'RichText', props: { id: 't', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: '1' }] }] } } }),
    locale,
    props: { uiLocale: locale },
  })
  await until(() => quick('RichText') !== null, 'showing the strip')
  await tool('style')
  await until(() => swatches().length > 0, 'showing the colours')
}

describe('the new parts of the window', () => {
  it('have their words in both languages', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort())
    const both = zhCN as Record<string, string>
    expect(Object.entries(en).filter(([key, words]) => both[key] === words || !/\p{Script=Han}/u.test(both[key] ?? ''))).toEqual([])
  })

  it.each(['en', 'zh-CN'] as const)(
    'take every word they show from the files with the words: %s',
    async (locale) => {
      await openNewParts(locale)
      const words = new Set([
        ...Object.values(locale === 'en' ? en : zhCN),
        ...Object.values(MESSAGES[locale].editor).filter((value): value is string => typeof value === 'string'),
        ...[...document.querySelectorAll('[data-quick-add]')].map((button) => sectionName(String(button.getAttribute('data-quick-add')), locale)),
      ])
      // a text with a place for a name or a number in it
      const patterns = [...words]
        .filter((text) => text.includes('{'))
        .map((text) => new RegExp(`^${text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '.+')}$`))
      const known = (text: string) => words.has(text) || patterns.some((pattern) => pattern.test(text))
      const unknown: string[] = []
      const look = async (part: keyof typeof NEW_PARTS) => {
        const root = document.querySelector(NEW_PARTS[part])
        if (!root) return unknown.push(`${part}: not there`)
        const said = [root, ...root.querySelectorAll('*')].flatMap((element) => [
          ...['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name)),
          ...(element.closest('.ProseMirror, style') ? [] : [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent)),
        ])
        // colour values and numbers are no words
        for (const text of said.map((value) => value?.trim() ?? ''))
          if (/\p{L}/u.test(text) && !/^#[0-9a-f]{0,6}$/i.test(text) && !known(text)) unknown.push(`${part}: ${text}`)
      }
      await look('the strip of popular sections')
      await look('the colours of the site')
      await tool('pages')
      await look('the number of sections')
      await select(1)
      await look('the box for formatted text')
      expect([...new Set(unknown)]).toEqual([])
    },
    30_000,
  )

  it('say nothing in English beside the colours of the advanced panel in Chinese', async () => {
    await openEditor({ page: page(hero('h')), locale: 'zh-CN', view: 'advanced', props: { uiLocale: 'zh-CN' } })
    await until(() => document.querySelector('#theme-color-primary:not(:disabled)') !== null, 'reading the colours')
    const panel = document.querySelector('#theme-color-primary')?.closest('fieldset')
    const names = [...(panel?.querySelectorAll('[aria-label]') ?? [])].map((control) => control.getAttribute('aria-label') ?? '')
    expect(names.length).toBeGreaterThan(0)
    expect(names.filter((name) => /[a-z]{4,}/i.test(name))).toEqual([])
  })

  it('can be hit with a finger: every button is at least 44 by 44', async () => {
    await openNewParts('en')
    await select(1)
    /** What a class like min-h-11 or size-11 comes to, in pixels */
    const least = (element: Element, names: string) =>
      Math.max(0, ...[...element.classList].map((name) => Number(new RegExp(`^(?:${names})-(\\d+(?:\\.\\d+)?)$`).exec(name)?.[1] ?? 0) * 4))
    const small: string[] = []
    const measure = (root: ParentNode, where: string) => {
      const controls = [...root.querySelectorAll('button, input, [role="button"]')].filter((control) => !control.closest('.react-colorful'))
      if (controls.length === 0) small.push(`${where}: nothing to press`)
      for (const control of controls) {
        const wordless = control.tagName === 'BUTTON' && !control.textContent?.trim()
        if (least(control, 'size|min-h|h') < 44 || (wordless && least(control, 'size|min-w|w') < 44))
          small.push(`${where}: ${control.getAttribute('aria-label') ?? control.textContent}`)
      }
    }
    for (const part of ['the strip of popular sections', 'the colours of the site', 'the box for formatted text'] as const) {
      const root = document.querySelector(NEW_PARTS[part])
      if (root) measure(root, part)
      else small.push(`${part}: not there`)
    }
    await press(swatches()[0])
    measure(document.querySelector('.react-colorful')?.closest('[role="dialog"]') as HTMLElement, 'the colour picker')
    expect(small).toEqual([])
  }, 30_000)

  it('say for every button that has only a picture what it does', async () => {
    await openNewParts('en')
    await select(1)
    const nameless = [...document.querySelectorAll(`:is(${Object.values(NEW_PARTS).join(', ')}) button`)].filter(
      (button) => !button.textContent?.trim() && !button.getAttribute('aria-label'),
    )
    expect(nameless).toEqual([])
    // the buttons of one bar do not all carry the same name
    const bar = [...document.querySelectorAll(`${NEW_PARTS['the box for formatted text']} button`)].map(
      (button) => button.getAttribute('aria-label') ?? button.textContent,
    )
    expect(bar.length).toBeGreaterThanOrEqual(4)
    expect(new Set(bar).size).toBe(bar.length)
  })
})

it('has no motion preview of its own: the motion panel plays inside the page', async () => {
  await openEditor({ page: page(hero('h')) })
  await tool('motion')
  expect(editorWindow().hasAttribute('data-canvas-motion-preview')).toBe(false)
})
