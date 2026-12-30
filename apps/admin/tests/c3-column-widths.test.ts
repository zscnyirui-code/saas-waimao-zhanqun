// @vitest-environment happy-dom
// Draggable column widths: the ratio a Columns block accepts, the published page, and the handle in the real Puck canvas.
// happy-dom has no layout, so the row's width and gap are given here; how the handle looks and lines up needs a real browser.
import { MESSAGES } from '@platform/i18n'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { renderBlockPreview } from '@/editor/block-preview'
import { moveColumnEdge } from '@/editor/columns-resize'
import { fromPuckData } from '@/editor/puck-data'
import { visitPageText } from '@/server/site-translation'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn() },
  lifecycle: { acquireLockAction: vi.fn(), renewLockAction: vi.fn(), releaseLockAction: vi.fn(), listPagesAction: vi.fn(), versionHistoryAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))

type Block = { type: string; props: Record<string, unknown> & { id: string } }
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), ...extra, id },
})
const words = (id: string, text: string) => block('RichText', id, { content: { blocks: [{ type: 'p', children: [{ text }] }] } })
const columns = (ratio: string, extra: Record<string, unknown> = {}) =>
  block('Columns', 'cols', { ratio, first: [words('left', 'Left words')], second: [words('right', 'Right words')], ...extra })
const page = (...content: Block[]) => ({ root: { props: { title: 'Factory' } }, content }) as unknown as PageData
const PRESETS = ['1:1', '1:2', '2:1', '1:1:1']

describe('the ratio of a Columns block', () => {
  it.each([...PRESETS, '35:65', '20:50:30', '1:99', '99:1'])('takes %s and gives it back unchanged', (ratio) => {
    const read = fromPuckData(page(columns(ratio)), FULL_BLOCK_REGISTRY)
    expect(read.ok ? (read.page.content[0] as unknown as Block).props.ratio : read.issues).toBe(ratio)
  })

  it.each(['', '1', '0:5', '5:0', '100:1', '1:1:1:1', '1.5:1', 'a:b', '1:1;color:red', '35 : 65', '1:1\n', '-1:2'])('refuses %j', (ratio) => {
    expect(fromPuckData(page(columns(ratio)), FULL_BLOCK_REGISTRY).ok).toBe(false)
  })

  it('is not offered as text to translate', () => {
    const seen: string[] = []
    visitPageText(page(columns('35:65')), (key, value) => seen.push(`${key}=${value}`))
    expect(seen.join('\n')).toContain('Left words')
    expect(seen.join('\n')).not.toMatch(/ratio|35:65/)
  })
})

describe('moveColumnEdge', () => {
  it.each([
    ['1:1', 0, -15, '35:65'],
    ['1:1', 0, 15, '65:35'],
    ['1:1', 0, -90, '10:90'],
    ['1:1', 0, 90, '90:10'],
    ['35:65', 0, 1, '36:64'],
    ['20:50:30', 0, 10, '30:40:30'],
    ['20:50:30', 1, -10, '20:40:40'],
    ['20:50:30', 1, 90, '20:70:10'],
    ['20:50:30', 0, 90, '60:10:30'],
  ])('%s, edge %i by %i gives %s', (ratio, index, by, expected) => {
    expect(moveColumnEdge(ratio, index, by)).toBe(expected)
  })

  it.each([['1:1:1'], ['1:2'], ['2:1'], ['33:66'], ['7:3:5']])('%s gives whole shares that add up to 100', (ratio) => {
    for (const by of [-90, -7.4, 0, 0.5, 12.6, 90]) {
      const shares = moveColumnEdge(ratio, 0, by).split(':').map(Number)
      expect(shares.every((share) => Number.isInteger(share) && share >= 10)).toBe(true)
      expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100)
    }
  })

  it('leaves the column that does not touch the edge alone', () => {
    const firsts = [-20, 0, 20].map((by) => moveColumnEdge('1:1:1', 1, by).split(':')[0])
    expect(new Set(firsts)).toEqual(new Set(['33']))
    const thirds = [-20, 0, 20].map((by) => moveColumnEdge('1:1:1', 0, by).split(':')[2])
    expect(new Set(thirds).size).toBe(1)
  })
})

describe('the published page', () => {
  const publish = (cols: Block) => {
    const demo = buildDemoCompileInput()
    const about = { id: '00000000-0000-4000-8000-000000000011', route: '/columns', type: 'CUSTOM' }
    const pages = [...demo.site.pages, { ...about, document: { schemaVersion: 1, locales: { en: page(cols) } } }]
    const settings = { ...demo.site.settings, defaultLocale: 'en', locales: ['en'] }
    const input = { ...demo, trustLevel: 'T1', site: { ...demo.site, settings, pages } } as unknown as typeof demo
    const files = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY).files
    const html = files['columns/index.html']?.content ?? ''
    const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1])
    const sheets = Object.entries(files).flatMap(([name, file]) => (name.endsWith('.css') ? [file.content] : []))
    const body = document.createElement('div')
    body.innerHTML = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
    const row = body.querySelector<HTMLElement>('.block-columns')
    if (!row) throw new Error('no .block-columns on the published page')
    return { row, css: [...inline, ...sheets].join('\n') }
  }
  /** The css inside every `@media (condition)`, and the css outside any @media */
  const split = (css: string, condition: string) => {
    let inside = ''
    const outside = css.replace(/@media([^{]*)\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g, (_, query: string, body: string) => {
      if (query.replace(/\s/g, '') === condition.replace(/\s/g, '')) inside += body
      return ''
    })
    return { inside, outside }
  }

  it('carries the dragged widths, and lays the columns out side by side only from a tablet up', () => {
    const { row, css } = publish(columns('35:65'))
    expect(row.dataset.ratio).toBe('35:65')
    expect(row.getAttribute('style')).toMatch(/--columns:\s*minmax\(0, 35fr\) minmax\(0, 65fr\)/)
    expect(row.children).toHaveLength(2)
    expect(row.children[0]?.textContent).toContain('Left words')
    const { inside, outside } = split(css, '(min-width: 48rem)')
    expect(outside).toMatch(/\.block-columns\s*\{[^}]*grid-template-columns:\s*(?:minmax\(0, 1fr\)|1fr)\s*[;}]/)
    expect(outside).not.toContain('var(--columns)')
    expect(inside).toMatch(/\.block-columns\s*\{[^}]*grid-template-columns:\s*var\(--columns\)/)
  })

  it('puts the first column last on a phone when the merchant chose so', () => {
    const { row, css } = publish(columns('1:2', { stackOrder: 'last' }))
    expect(row.outerHTML).toMatch(/^<div[^>]*data-stack-order="last"/)
    const { inside, outside } = split(css, '(max-width: 47.99rem)')
    expect(inside).toMatch(/\.block-columns\[data-stack-order="?last"?\] > :first-child\s*\{[^}]*order:\s*1/)
    expect(outside).not.toContain('data-stack-order')
    expect(publish(columns('1:2', { stackOrder: 'first' })).row.outerHTML).not.toContain('data-stack-order="last"')
  })

  it('shows a third column only when something is in it', () => {
    expect(publish(columns('1:1:1')).row.children).toHaveLength(2)
    const three = publish(columns('20:50:30', { third: [words('more', 'Third words')] })).row
    expect(three.children).toHaveLength(3)
    expect(three.getAttribute('style')).toContain('minmax(0, 20fr) minmax(0, 50fr) minmax(0, 30fr)')
  })
})

it('renders a Columns block without Puck around it, and then without a handle', () => {
  const def = FULL_BLOCK_REGISTRY.get('Columns')
  if (!def) throw new Error('no Columns block')
  const slot = () => h('p', null, 'in a column')
  const props = { ...columns('35:65').props, first: slot, second: slot, third: slot }
  const html = renderToStaticMarkup(renderBlockPreview({ def, props, locale: 'en', factValues: {}, required: false, depth: 1, containerTypes: ['Columns'] }))
  expect(html).toContain('data-ratio="35:65"')
  expect(html).toContain('in a column')
  expect(html).not.toContain('separator')
})

describe('the handle in the editor', () => {
  const ROW = 1016
  const GAP = 16
  let host: HTMLDivElement
  let root: Root
  let frame: Document
  let view: Window & typeof globalThis

  const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const status = () => host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')
  const edges = () => [...frame.querySelectorAll<HTMLElement>('[role="separator"]')]
  const edge = (index = 0) => edges()[index] as HTMLElement
  const row = () => edge().parentElement as HTMLElement
  const childOf = (index: number) =>
    [...(row().children[index]?.querySelectorAll<HTMLElement>('[data-puck-component]') ?? [])].map((c) => c.dataset.puckComponent)

  async function open(cols: Block, locale: 'en' | 'zh-CN' = 'en') {
    const editor = h(EditorClient, {
      locale,
      uiLocale: locale,
      initialPage: page(cols),
      persisted: { pageId: 'd9a60000-0000-4000-8000-000000000001', draftVersion: 5 },
      requiredBlockIds: [],
    })
    await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never, editor)))
    await settle(350)
    frame = host.querySelector('iframe')?.contentDocument as Document
    view = frame.defaultView as typeof view
    // happy-dom has no layout, no hit testing and no pointer capture
    for (const doc of [document, frame]) doc.elementsFromPoint = () => []
    Object.defineProperty(row(), 'clientWidth', { value: ROW, configurable: true })
    row().style.columnGap = `${GAP}px`
    view.Element.prototype.setPointerCapture ??= () => {}
  }
  const pointer = (type: string, clientX = 0, button = 0) =>
    act(async () => {
      edge().dispatchEvent(new view.PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, clientX, button }))
    })
  const press = async (key: string) => {
    await act(async () => void frame.activeElement?.dispatchEvent(new view.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    await settle()
  }
  const button = (name: string) => {
    const found = [...host.querySelectorAll('button')].find((b) => [b.getAttribute('aria-label'), b.title, b.textContent?.trim()].includes(name))
    if (!found) throw new Error(`no button ${name}`)
    return found
  }
  /** The Columns block as last sent to the server, after a check that the server would take the page */
  const lastSent = () => {
    const read = fromPuckData(actions.saveDraftAction.mock.calls.at(-1)?.[3], FULL_BLOCK_REGISTRY)
    if (!read.ok) throw new Error(read.issues.join('\n'))
    return (read.page.content[0] as unknown as Block).props
  }
  async function saved() {
    await act(async () => button('Save draft').click())
    await settle()
    return lastSent()
  }
  const ids = (list: unknown) => (list as Block[]).map((b) => b.props.id)

  beforeEach(() => {
    ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width: 1440, height: 900 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.clearAllMocks()
    lifecycle.acquireLockAction.mockResolvedValue({ ok: true, acquired: true, holderUserId: 'me', holderName: 'Me', expiresAt: '2030-01-01T00:00:00.000Z' })
    lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
    lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })
    lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
    actions.saveDraftAction.mockResolvedValue({ ok: true, draftVersion: 6 })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('stands between two columns as a named, focusable splitter, one for each pair', async () => {
    await open(columns('1:1'))
    expect(edges()).toHaveLength(1)
    expect(['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map((name) => edge().getAttribute(name))).toEqual(['50', '10', '90'])
    expect(edge().getAttribute('aria-label')?.trim()).toBeTruthy()
    expect(edge().tabIndex).toBe(0)
    await act(async () => root.unmount())
    root = createRoot(host)
    await open(columns('1:1:1', { third: [words('more', 'Third words')] }))
    expect(edges()).toHaveLength(2)
    expect(new Set(edges().map((e) => e.getAttribute('aria-label'))).size).toBe(2)
  })

  it('drag: shows the width while moving, autosaves it on release, and one Undo brings the old one back', async () => {
    await open(columns('1:1'))
    const before = status()
    const outside = vi.fn()
    for (let el = edge().parentElement; el; el = el.parentElement) el.addEventListener('pointerdown', outside)
    await pointer('pointerdown', 508)
    expect(outside).not.toHaveBeenCalled()
    await pointer('pointermove', 408)
    await pointer('pointermove', 358)
    expect(row().dataset.ratio).toBe('35:65')
    expect(edge().getAttribute('aria-valuenow')).toBe('35')
    await settle()
    expect(status()).toBe(before)
    await pointer('pointerup', 358)
    await settle(2400)
    expect(actions.saveDraftAction).toHaveBeenCalledTimes(1)
    const props = lastSent()
    expect(props.ratio).toBe('35:65')
    expect([ids(props.first), ids(props.second)]).toEqual([['left'], ['right']])
    expect([childOf(0), childOf(1)]).toEqual([['left'], ['right']])
    expect(frame.querySelector('[data-dnd-dragging]')).toBeNull()
    await act(async () => button('undo').click())
    await settle()
    expect(row().dataset.ratio).toBe('1:1')
    expect((await saved()).ratio).toBe('1:1')
  })

  it('drag: stops at 10 percent and follows the page direction', async () => {
    await open(columns('1:1'))
    row().style.direction = 'rtl'
    await pointer('pointerdown', 508)
    await pointer('pointermove', 408)
    expect(row().dataset.ratio).toBe('60:40')
    await pointer('pointermove', -2000)
    expect(row().dataset.ratio).toBe('90:10')
    await pointer('pointerup', -2000)
    expect((await saved()).ratio).toBe('90:10')
  })

  it('drag: Escape, a lost pointer, a press without a move and the right button change nothing', async () => {
    await open(columns('1:2'))
    const before = status()
    const unchanged = async () => {
      await settle(300)
      expect(row().dataset.ratio).toBe('1:2')
      expect(status()).toBe(before)
    }
    await pointer('pointerdown', 300)
    await pointer('pointermove', 400)
    expect(row().dataset.ratio).not.toBe('1:2')
    await press('Escape')
    expect(row().dataset.ratio).toBe('1:2')
    await pointer('pointermove', 500)
    await pointer('pointerup', 500)
    await unchanged()

    await pointer('pointerdown', 300)
    await pointer('pointermove', 400)
    await pointer('pointercancel', 400)
    await pointer('pointerup', 400)
    await unchanged()

    await pointer('pointerdown', 300)
    await pointer('pointerup', 300)
    await unchanged()

    await pointer('pointerdown', 300, 2)
    await pointer('pointermove', 400)
    expect(row().dataset.ratio).toBe('1:2')
    await pointer('pointerup', 400, 2)
    await unchanged()
    expect(actions.saveDraftAction).not.toHaveBeenCalled()
  })

  it('keyboard: the arrows move the edge by one, the other way round from right to left, and keep the focus', async () => {
    await open(columns('1:1'))
    await act(async () => edge().focus())
    await press('ArrowLeft')
    await press('ArrowLeft')
    expect(row().dataset.ratio).toBe('48:52')
    expect(frame.activeElement).toBe(edge())
    await press('ArrowRight')
    expect((await saved()).ratio).toBe('49:51')
    row().style.direction = 'rtl'
    await act(async () => edge().focus())
    await press('ArrowLeft')
    expect((await saved()).ratio).toBe('50:50')
    await press('a')
    expect(row().dataset.ratio).toBe('50:50')
  })

  it.each(['en', 'zh-CN'] as const)('the panel (%s) lists the presets plus the dragged width, and a preset replaces it', async (locale) => {
    await open(columns('35:65'), locale)
    await act(async () => frame.querySelector<HTMLElement>('[data-puck-component="cols"]')?.click())
    await settle(200)
    const list = () => [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.getAttribute('label') === '1:1:1')) as HTMLSelectElement
    const labels = () => [...list().options].map((o) => o.getAttribute('label') ?? '')
    expect(labels().filter((l) => PRESETS.includes(l))).toEqual(PRESETS)
    expect(labels()).toHaveLength(5)
    expect(list().selectedOptions[0]?.getAttribute('label')).toContain('35:65')
    await act(async () => {
      const select = list()
      select.value = [...select.options].find((o) => o.getAttribute('label') === '1:2')?.value ?? ''
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(200)
    expect(row().dataset.ratio).toBe('1:2')
    expect(labels()).toEqual(PRESETS)
    expect(list().selectedOptions[0]?.getAttribute('label')).toBe('1:2')
  })
})
