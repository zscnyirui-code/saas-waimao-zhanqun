// @vitest-environment happy-dom
// The full editor on a phone: Undo, Redo, Save draft and Publish are not taken away, with the panel under the canvas open or closed.
//
// What this proves in CI: the real EditorClient with the real Puck, with Puck's own stylesheet and every stylesheet the editor
// imports, at phone width. No style that applies there puts one of the four in a box that is not drawn (display: none,
// visibility: hidden) or in a row of height 0 of Puck's grid that cuts off what sticks out.
// What it cannot prove, because happy-dom has no layout and Tailwind's classes are not compiled here: sizes, what lies over what,
// what ends beyond the edge of the screen, touches. That is e2e/editor-phone.spec.ts, in a real browser.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

const { actions, lifecycle, publish } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn() },
  lifecycle: {
    acquireLockAction: vi.fn(),
    renewLockAction: vi.fn(),
    releaseLockAction: vi.fn(),
    lockStatusAction: vi.fn(),
    listPagesAction: vi.fn(),
    versionHistoryAction: vi.fn(),
    versionDiffAction: vi.fn(),
    restoreVersionAction: vi.fn(),
    createPageAction: vi.fn(),
    duplicatePageAction: vi.fn(),
    renamePageRouteAction: vi.fn(),
    deletePageAction: vi.fn(),
  },
  publish: { publishReleaseAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/publish-action', () => publish)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))

type Lang = 'en' | 'zh-CN'
const NAMES = {
  en: { undo: /^undo$/i, redo: /^redo$/i, save: /^Save draft$/, publish: /^Publish$/ },
  'zh-CN': { undo: /^撤销$/, redo: /^重做$/, save: /^保存草稿$/, publish: /^发布$/ },
} as const
const ALWAYS = ['undo', 'redo', 'save', 'publish'] as const
const PAGE_ID = 'd9a60000-0000-4000-8000-000000000301'

/** The stylesheets that the files of the editor import, in the order of the files: a fix may stand in any of them */
function editorStyles(): string {
  const src = resolve(import.meta.dirname, '../src')
  const require = createRequire(import.meta.url)
  const sheets = new Set<string>()
  for (const folder of ['app/editor', 'editor'])
    for (const file of readdirSync(join(src, folder)).sort()) {
      if (!/\.tsx?$/.test(file)) continue
      const path = join(src, folder, file)
      for (const [, name] of readFileSync(path, 'utf8').matchAll(/^import '([^']+\.css)'/gm)) {
        const sheet = name as string
        sheets.add(sheet.startsWith('.') ? resolve(dirname(path), sheet) : sheet.startsWith('@/') ? join(src, sheet.slice(2)) : require.resolve(sheet))
      }
    }
  // Puck's first, as editor-client.tsx imports it before its own files
  const all = [...sheets].sort((a, b) => Number(b.includes('puckeditor')) - Number(a.includes('puckeditor')))
  expect(all.filter((path) => path.includes('puckeditor'))).toHaveLength(1)
  return all.map((path) => readFileSync(path, 'utf8')).join('\n')
}

let host: HTMLDivElement
let root: Root
let sheet: HTMLStyleElement

const settle = (ms = 200) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
const nameOf = (e: Element) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || '').trim()
const buttons = (name: RegExp) => [...document.querySelectorAll('button')].filter((one) => name.test(nameOf(one)))
const click = async (e: Element | null | undefined) => {
  if (!e) throw new Error('nothing to click')
  await act(async () => (e as HTMLElement).click())
  await settle()
}

/** The rows of a grid, each whole: a space inside a function such as minmax(0, 55%) does not part it */
const rowsOf = (grid: Element): string[] => getComputedStyle(grid).gridTemplateRows.match(/(?:[^\s(]|\((?:[^()]|\([^()]*\))*\))+/g) ?? []
/** The lower and the upper limit of a row; a row of one size has that size for both */
const limitsOf = (row: string | undefined): [string, string] => {
  const [, low, high] = /^minmax\(\s*([^,]+?)\s*,\s*(.+?)\s*\)$/.exec(row ?? '') ?? []
  return low && high ? [low, high] : [row ?? '', row ?? '']
}
const NOTHING = /^0(px|%)?$/

/** Everything that takes the element off the screen according to the styles that apply to it; empty if nothing does */
function takenAwayBy(element: Element): string {
  const why: string[] = []
  for (let e: Element | null = element; e && e !== document.body; e = e.parentElement) {
    const style = getComputedStyle(e)
    const what = `${e.tagName.toLowerCase()}.${e.className}`
    if (style.display === 'none') why.push(`display: none on ${what}`)
    if (style.visibility === 'hidden') why.push(`visibility: hidden on ${what}`)
    const grid = e.parentElement
    if (!/_PuckLayout-header_/.test(e.className) || !grid) continue
    const [, highest] = limitsOf(rowsOf(grid)[0])
    if (NOTHING.test(highest) && style.overflow !== 'visible') why.push(`a row of height 0 that cuts off ${what}`)
  }
  return why.join('; ')
}
/** For each of the four: '' if at least one copy of it is left on the screen, otherwise what takes the first one away */
const state = (lang: Lang) =>
  Object.fromEntries(
    ALWAYS.map((control) => {
      const why = buttons(NAMES[lang][control]).map(takenAwayBy)
      return [control, why.length === 0 ? 'there is no such button' : why.includes('') ? '' : why[0]]
    }),
  )
const AT_HAND = { undo: '', redo: '', save: '', publish: '' }

async function open(width: number, lang: Lang): Promise<void> {
  ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width, height: 844 })
  const block = (type: string, id: string) => ({ type, props: { ...structuredClone(coreRegistry.get(type)?.defaults), id } })
  const page = { root: { props: { title: 'Sample' } }, content: [block('Hero', 'hero'), block('InquiryForm', 'form')] } as unknown as PageData
  await act(async () => {
    root.render(
      h(
        NextIntlClientProvider,
        { locale: lang, messages: MESSAGES[lang], timeZone: 'UTC' } as never,
        h(EditorClient, { uiLocale: lang, locale: 'en', initialPage: page, persisted: { pageId: PAGE_ID, draftVersion: 5 }, requiredBlockIds: ['form'] }),
      ),
    )
  })
  await settle(300)
  if (width < 1024) {
    const words = (MESSAGES[lang].editor as unknown as Record<string, string>).switchToVisual
    await click([...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === words))
    await settle(300)
  }
  expect(document.querySelector('[class*="_PuckLayout-inner_"]'), 'the full editor is open').not.toBeNull()
  // after the start: the canvas copies the styles of the page into its frame and waits for them
  sheet = document.head.appendChild(document.createElement('style'))
  sheet.textContent = editorStyles()
}

const panelIsOpen = () => /_PuckLayout--leftSideBarVisible_/.test(document.querySelector('[class*="_PuckLayout-inner_"]')?.parentElement?.className ?? '')
/** Each tab of the bar opens the panel under the canvas; the open one closes it. */
const tabs = () => [...document.querySelectorAll('[class*="_NavItem-link_"]')]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture-me',
    holderName: 'Me',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [{ pageId: PAGE_ID, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 5, locales: ['en'], updatedAt: '2026-01-01T00:00:00.000Z' }],
  })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  sheet?.remove()
  vi.unstubAllGlobals()
})

describe.each(['en', 'zh-CN'] as const)('%s', (lang) => {
  it.each([320, 390, 430, 637])('at %i px no style takes Undo, Redo, Save draft or Publish away while the panel is closed', async (width) => {
    await open(width, lang)
    expect(panelIsOpen()).toBe(false)
    expect(state(lang)).toEqual(AT_HAND)
  })

  it.each([320, 390, 430, 637])('at %i px no style takes them away while a panel is open, whichever it is', async (width) => {
    await open(width, lang)
    const count = tabs().length
    expect(count).toBeGreaterThanOrEqual(3)
    const found: Record<string, unknown> = {}
    for (let index = 0; index < count; index++) {
      await click(tabs()[index])
      expect(panelIsOpen()).toBe(true)
      found[nameOf(tabs()[index] as Element)] = state(lang)
    }
    expect(Object.keys(found)).toHaveLength(count)
    for (const [tab, now] of Object.entries(found)) expect(now, `with ${tab} open`).toEqual(AT_HAND)
  })

  // Holds on main too, as Puck's own menu ends at 638 px. It also shows that the check above can tell a button that is there from one that is not.
  it.each([638, 1024, 1440])('at %i px they stand in the header, as before', async (width) => {
    await open(width, lang)
    if (width >= 1024) expect(panelIsOpen()).toBe(true)
    expect(state(lang)).toEqual(AT_HAND)
    for (const control of ALWAYS) expect(buttons(NAMES[lang][control]).filter((one) => one.closest('header') && !takenAwayBy(one))).toHaveLength(1)
  })

  it('at 390 px the enlarged panel is higher than the open one, and the header keeps its row', async () => {
    await open(390, lang)
    await click(tabs()[0])
    const rows = () => rowsOf(document.querySelector('[class*="_PuckLayout-inner_"]') as Element)
    const panel = () => limitsOf(rows()[2])
    const percent = (size: string) => {
      expect(size, 'a share of the editor').toMatch(/^\d+(\.\d+)?%$/)
      return Number.parseFloat(size)
    }
    expect(rows(), 'header, canvas, panel, side panel, bar').toHaveLength(5)
    const before = percent(panel()[1])
    expect(before).toBeGreaterThan(0)
    await click(document.querySelector('[class*="_Nav-mobileActions_"] button'))
    expect(document.querySelector('[class*="_PuckLayout--isExpanded_"]'), 'the panel is enlarged').not.toBeNull()
    expect(rows()).toHaveLength(5)
    expect(percent(panel()[1]), 'the enlarged panel may grow higher than the open one').toBeGreaterThan(before)
    // in a short window the panel gives way, or the tabs and the button that makes it small again leave the screen
    expect(panel()[0], 'the enlarged panel may shrink to nothing').toMatch(NOTHING)
    expect(rows()[0]).not.toMatch(NOTHING)
    expect(state(lang)).toEqual(AT_HAND)
  })

  it.each([320, 390])('at %i px Save draft is called the same in its title, as the other buttons drawn as icons', async (width) => {
    await open(width, lang)
    const [save] = buttons(NAMES[lang].save).filter((one) => one.closest('[class*="_PuckLayout-header_"]'))
    expect(save?.title).toMatch(NAMES[lang].save)
    expect(save?.title).toBe(nameOf(save as Element))
  })

  it('at 390 px the chevron of the menu that Puck no longer has to open is gone', async () => {
    await open(390, lang)
    const chevrons = buttons(/^(Toggle menu bar|展开或收起菜单栏)$/)
    // Puck draws it at every width and hides it itself from 638 px
    expect(chevrons).toHaveLength(1)
    expect(takenAwayBy(chevrons[0] as Element)).not.toBe('')
  })
})

/** Our own buttons in the header, without Puck's: how each is called and what it looks like */
const ours = () =>
  [...document.querySelectorAll('header [class*="_MenuBar-inner_"] button')]
    .filter((one) => !one.closest('[class*="_MenuBar-history_"]'))
    .map((one) => `${nameOf(one)} | ${one.className}`)

describe('the header of a phone', () => {
  it('is there below 638 px, and not from 1024 px on', async () => {
    const at: Record<number, string[]> = {}
    for (const width of [320, 390, 637, 638, 1024, 1440]) {
      await open(width, 'en')
      at[width] = ours()
      expect(
        at[width]?.some((one) => one.startsWith('Publish |')),
        `Publish at ${width}`,
      ).toBe(true)
      await act(async () => root.unmount())
      sheet.remove()
      root = createRoot(host)
    }
    expect(at[320]).toEqual(at[637])
    expect(at[390]).toEqual(at[637])
    expect(at[1024]).toEqual(at[1440])
    expect(at[637], 'the phone has a header of its own').not.toEqual(at[1440])
  }, 60_000)
})

describe('editor-phone.css', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../src/app/editor/editor-phone.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const named = [...new Set([...css.matchAll(/\[class\*=\s*["']?([^"'\]]+)/g)].map((match) => match[1] as string))]
  const puck = readFileSync(createRequire(import.meta.url).resolve('@puckeditor/core/no-external.css'), 'utf8')
  const classes = new Set([...puck.matchAll(/\.(_[A-Za-z][\w-]*)/g)].map((match) => match[1] as string))

  // the class names of Puck end in a number that changes with its version: we name them without it
  it('names only classes that the installed Puck has', () => {
    expect(named.length).toBeGreaterThan(5)
    expect(classes.size).toBeGreaterThan(100)
    expect(named.filter((part) => ![...classes].some((name) => name.startsWith(part)))).toEqual([])
  })

  it('names them in full, so that a part of a name does not hit another one', () => {
    expect(named.filter((part) => !/^_[A-Z][A-Za-z]*(-[a-z][A-Za-z]*|--[a-z][A-Za-z]*)?_$/.test(part))).toEqual([])
  })
})
