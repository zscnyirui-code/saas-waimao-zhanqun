// @vitest-environment happy-dom
// The 20 ready-made combinations: what the recipes of demo1 to demo20 say, drawn, added whole and in one step, in the
// library and in the panel of combinations. The colors and letters of a site change only after a yes, and can be taken back.
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { applyOverrides, checkContrast, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const shop = vi.hoisted(() => ({ saved: [] as unknown[] }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({
  listCombinationsAction: async () => ({ ok: true, combinations: shop.saved }),
  saveCombinationAction: vi.fn(),
  deleteCombinationAction: vi.fn(),
}))

import { OneClickTheme } from '@/app/editor/one-click-theme'
import { MAX_TOTAL_BLOCKS } from '@/editor/dnd-guards'
import { useEditorPlugins } from '@/editor/editor-plugins'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { PRESET_COMBINATIONS, presetBlocks, presetLook, presetNote, presetTypes } from '@/editor/preset-combinations'
import { buildPuckConfig } from '@/editor/puck-config'
import { placeForSet, SectionLibrary } from '@/editor/section-library'
import { thumbnailHtml } from '@/editor/section-thumbnail'
import { templateSwitchSchema } from '@/server/site-template-switch'

type Locale = 'en' | 'zh-CN'
const configOf = (contentLocale: Locale) => buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale, sampleContent: true })

const A = 'Announcement Hero ProductGrid FeatureStrip CtaBanner Subscribe InquiryForm'
const B = 'Announcement Hero Showcase ProductGrid CtaBanner Subscribe InquiryForm'
const C = 'Announcement Hero ProductGrid FeatureStrip InquiryForm Subscribe'
const D = 'Announcement Hero ProductGrid FeatureStrip WhatsAppButton Subscribe InquiryForm'
// the recipes of December 28, 2026: sections | bar, tone | hero | cards, in a row | sign-up | theme | accent | fonts of its own
const RECIPES: [string, string, string, string, string, string, string, string?][] = [
  [A, 'bar info', 'full-bleed', 'image-top 4', 'inline', 'lighting-studio', '#075985'],
  [A, 'split notice', 'boxed', 'overlay 2', 'band', 'lighting-industrial', '#92400e'],
  [C, 'centered promo', 'split', 'image-top 2', 'card', 'furniture-warm', '#065f46', 'noto-serif source-sans'],
  [D, 'centered notice', 'split', 'image-top 4', 'inline', 'textiles-ruby', '#075985', 'manrope inter'],
  [B, 'bar notice', 'split', 'side-by-side 2', 'inline', 'machinery-midnight', '#075985', 'ibm-plex-sans inter'],
  [B, 'split info', 'full-bleed', 'overlay 4', 'band', 'auto-parts-studio', '#92400e', 'noto-sans noto-sans'],
  [A, 'centered info', 'split', 'side-by-side 2', 'card', 'appliance-warmhome', '#065f46'],
  [C, 'split promo', 'full-bleed', 'side-by-side 2', 'band', 'packaging-forest', '#3730a3', 'source-sans source-sans'],
  [D, 'centered info', 'boxed', 'image-top 4', 'band', 'electronics-midnight', '#065f46', 'manrope inter'],
  [B, 'split notice', 'boxed', 'image-top 3', 'inline', 'building-warm', '#075985', 'source-sans source-sans'],
  [D, 'centered promo', 'full-bleed', 'image-top 2', 'card', 'appliance-minimal', '#92400e'],
  [B, 'split info', 'boxed', 'overlay 4', 'band', 'appliance-precision', '#3730a3'],
  [C, 'bar promo', 'split', 'overlay 2', 'inline', 'beauty-ruby', '#3730a3', 'noto-serif inter'],
  [C, 'split promo', 'split', 'side-by-side 2', 'inline', 'lighting-architectural', '#065f46', 'source-sans source-sans'],
  [A, 'bar notice', 'split', 'side-by-side 2', 'inline', 'appliance-precision', '#92400e', 'source-sans source-sans'],
  [D, 'centered notice', 'full-bleed', 'image-top 2', 'card', 'lighting-architectural', '#3730a3'],
  [A, 'bar info', 'boxed', 'side-by-side 2', 'inline', 'auto-parts-studio', '#065f46', 'manrope manrope'],
  [C, 'bar promo', 'split', 'side-by-side 2', 'inline', 'lighting-industrial', '#075985'],
  [B, 'split notice', 'split', 'side-by-side 2', 'inline', 'appliance-minimal', '#3730a3', 'noto-sans noto-sans'],
  [D, 'centered promo', 'boxed', 'side-by-side 2', 'card', 'beauty-ruby', '#92400e', 'noto-sans noto-sans'],
]
const propsOf = (n: number, type: string) =>
  presetBlocks(PRESET_COMBINATIONS[n] as never, configOf('en')).find((b) => b.type === type)?.props as Record<string, unknown>

describe('the 20', () => {
  it('are the pairings of demo1 to demo20', () => {
    expect(PRESET_COMBINATIONS.map((item) => item.id)).toEqual(Array.from({ length: 20 }, (_, n) => `demo${n + 1}`))
    const made = PRESET_COMBINATIONS.map((item, n) => {
      const bar = propsOf(n, 'Announcement')
      const products = propsOf(n, 'ProductGrid')
      const { themeId, overrides } = presetLook(item)
      const row = [
        presetTypes(item).join(' '),
        `${bar._variant} ${bar.tone}`,
        propsOf(n, 'Hero')._variant,
        `${products._variant} ${products.columns}`,
        propsOf(n, 'Subscribe')._variant,
        themeId,
        overrides.color?.accent,
      ]
      return overrides.font ? [...row, `${overrides.font.heading} ${overrides.font.body}`] : row
    })
    expect(made).toEqual(RECIPES)
  })

  it('hold sections the site can publish, in looks that exist', () => {
    for (const locale of ['en', 'zh-CN'] as const)
      for (const item of PRESET_COMBINATIONS)
        for (const { type, props } of presetBlocks(item, configOf(locale))) {
          const def = FULL_BLOCK_REGISTRY.get(type)
          const { id: _id, _variant, ...own } = props
          expect(def?.props.safeParse(own).error, `${item.id} ${type}`).toBeUndefined()
          if (_variant) expect(def?.variants, `${item.id} ${type}`).toContain(_variant)
        }
  })

  it('all look different, and have names and notes of their own language', () => {
    const drawn = PRESET_COMBINATIONS.map((item) => thumbnailHtml(presetBlocks(item, configOf('en')) as never, 'en').replaceAll(item.id, ''))
    expect(new Set(drawn).size).toBe(20)
    for (const locale of ['en', 'zh-CN'] as const) {
      expect(new Set(PRESET_COMBINATIONS.map((item) => item.name[locale])).size).toBe(20)
      for (const item of PRESET_COMBINATIONS) {
        const words = `${item.name[locale]} ${presetNote(item, locale)}`
        expect(words).not.toMatch(/\b(component|container|variant|block)s?\b|组件|容器|变体|区块|undefined/i)
        if (locale === 'en') expect(words).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('come with colors that can be read and that the site accepts', () => {
    for (const item of PRESET_COMBINATIONS) {
      const { themeId, overrides } = presetLook(item)
      const theme = getBuiltinThemeById(themeId)
      if (!theme) throw new Error(themeId)
      expect(themeOverridesSchema.parse(overrides)).toEqual(overrides)
      expect(checkContrast(applyOverrides(theme.tokens, overrides)), item.id).toEqual([])
    }
  })
})

// ---------------------------------------------------------------- in the editor

type Block = { type: string; props: Record<string, unknown> & { id: string } }
const SITE = '11111111-1111-4111-8111-111111111111'
const HERO: Block = { type: 'Hero', props: { id: 'hero', headline: 'Lamps', media: { kind: 'none' }, align: 'start' } }
const TEXT: Block = { type: 'RichText', props: { id: 'text', content: { blocks: [{ type: 'p', children: [{ text: 'Hello' }] }] }, width: 'normal' } }

let host: HTMLDivElement
let root: Root
let look: { themeId: string; overrides: ThemeOverrides; updatedAt: string; canEdit: boolean }
let sent: Record<string, unknown>[]
let refuse: number | null
const canvas = { theme: vi.fn(), overrides: vi.fn() }
const notify = vi.fn()
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))

function Editor({ content, canEdit, uiLocale }: { content: Block[]; canEdit: boolean; uiLocale: Locale }) {
  const place = { uiLocale, contentLocale: 'en', canEdit, siteId: SITE, pageId: null, requiredBlockIds: [] } as const
  const window = { ...place, tool: 'add', openTool: vi.fn(), insertPlace: 'sensible', openLibraryAt: vi.fn(), device: 'desktop', saveNow: vi.fn(), notify }
  const plugins = useEditorPlugins(uiLocale, { siteId: SITE, canEdit, registry: FULL_BLOCK_REGISTRY, requiredBlockIds: [], onSiteChange: vi.fn() })
  const panel = plugins.find((plugin) => plugin.name === 'combinations')?.render
  return h(
    EditorWindowProvider,
    { value: window } as never,
    h(
      Puck,
      { config: CONFIG, data: { root: { props: { title: 'Home' } }, content } as unknown as Data, iframe: { enabled: false } } as never,
      h('div', { id: 'library' }, h(SectionLibrary, place)),
      h('div', { id: 'style' }, h(OneClickTheme, { onChange: canvas.overrides, onThemeChange: canvas.theme })),
      h('div', { id: 'panel' }, panel?.() as never),
    ),
  )
}
const CONFIG = configOf('en')

async function open(content: Block[], opts: { canEdit?: boolean; uiLocale?: Locale } = {}) {
  const uiLocale = opts.uiLocale ?? 'en'
  root = createRoot(host)
  const editor = h(Editor, { content, canEdit: opts.canEdit ?? true, uiLocale })
  await act(async () => root.render(h(NextIntlClientProvider, { locale: uiLocale, messages: {}, timeZone: 'UTC' } as never, editor)))
  await settle()
}
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: {
        appStore: { getState: () => { dispatch: (a: unknown) => void; state: { data: Data }; history: { back: () => void } } }
      }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const page = () => store().state.data.content as unknown as Block[]
const types = () => page().map((b) => b.type)
const $ = (selector: string) => host.querySelector(selector) as HTMLElement
const button = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text) as HTMLButtonElement
const click = async (element: Element | null | undefined) => {
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const cards = (where: string) => [...host.querySelectorAll(`${where} [data-ready-made]`)].map((el) => el.getAttribute('data-ready-made'))
const inside = (where: string, id: string) =>
  $(`${where} [data-ready-made="${id}"] [data-section-thumbnail] > div`)?.shadowRoot?.querySelector('.st-page') as Element

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  shop.saved = []
  look = { themeId: 'lighting-studio', overrides: { color: { primary: '#123456' } }, updatedAt: 't1', canEdit: true }
  sent = []
  refuse = null
  vi.stubGlobal('fetch', async (_url: string, init: { method?: string; body?: string } = {}) => {
    if (init.method !== 'PUT') return Response.json({ siteId: SITE, ...look })
    const body = JSON.parse(init.body ?? '{}') as typeof look
    sent.push(body as never)
    if (refuse) return new Response('{}', { status: refuse })
    look = { ...look, themeId: body.themeId, overrides: body.overrides, updatedAt: `t${sent.length + 1}` }
    return Response.json({ siteId: SITE, ...look })
  })
  for (const spy of [notify, canvas.theme, canvas.overrides]) spy.mockClear()
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('in the library', () => {
  it('stand above what the shop saved, a few first and all 20 on asking, each drawn whole', async () => {
    shop.saved = [{ id: 'mine', name: 'Mine', blocks: [HERO] }]
    await open([])
    expect(cards('#library')).toEqual(['demo1', 'demo2', 'demo3'])
    const order = [...host.querySelectorAll('#library [data-ready-made], #library [data-saved-combination], #library [data-section-card]')]
    expect(order[0]?.hasAttribute('data-ready-made')).toBe(true)
    expect(order[3]?.getAttribute('data-saved-combination')).toBe('mine')

    await click(button('Show all 20', $('#library')))
    expect(cards('#library')).toHaveLength(20)
    expect(host.querySelector('#library [data-section-card]')).toBeNull()
    for (const item of PRESET_COMBINATIONS) {
      expect(inside('#library', item.id).children, item.id).toHaveLength(presetTypes(item).length)
      expect(inside('#library', item.id).querySelector('img'), item.id).not.toBeNull()
    }
  })

  it('are added with one click, whole and in order, and one step back takes them out', async () => {
    await open([HERO, TEXT])
    await click($('#library [data-ready-made="demo1"] [role="button"]'))
    expect(types()).toEqual([...A.split(' '), 'Hero', 'RichText'])
    expect(page()[1]?.props).toMatchObject({ _variant: 'full-bleed', headline: 'Tell us what you are looking for' })
    expect(page()[2]?.props).toMatchObject({ _variant: 'image-top', columns: 4, examples: true })
    expect(notify).toHaveBeenLastCalledWith('Added: LED lighting', 'success')

    // Puck keeps a step once the page has been still for a moment
    await settle(400)
    await click($('#library [data-ready-made="demo3"] [role="button"]'))
    expect(types()).toEqual([...A.split(' '), ...C.split(' '), 'Hero', 'RichText'])
    expect(new Set(page().map((b) => b.props.id)).size).toBe(15)
    await settle(400)
    await act(async () => store().history.back())
    await settle()
    expect(types()).toEqual([...A.split(' '), 'Hero', 'RichText'])
    expect(sent).toEqual([])
  })

  it('go after the section in hand or on top, and never inside each other', () => {
    const content = [
      { type: 'Announcement', props: { id: 'bar' } },
      HERO,
      { type: 'Section', props: { id: 'area', children: [TEXT] } },
      { type: 'Footer', props: { id: 'foot' } },
    ]
    for (const [place, selected, at] of [
      ['sensible', undefined, 0],
      ['sensible', 'hero', 2],
      ['sensible', 'text', 3],
      ['sensible', 'foot', 0],
      ['top', 'hero', 0],
      [{ afterId: 'bar' }, 'hero', 1],
    ] as const)
      expect(placeForSet(content, place, selected)).toBe(at)
  })

  it('are refused as a whole when the page is full, and only shown to someone who may only look', async () => {
    const full = Array.from({ length: MAX_TOTAL_BLOCKS - 3 }, (_, n) => ({ type: 'Divider', props: { id: `line-${n}` } }))
    await open(full)
    await click($('#library [data-ready-made="demo1"] [role="button"]'))
    expect(types()).toHaveLength(full.length)
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('This page is full'), 'danger')
    await act(async () => root.unmount())

    await open([HERO], { canEdit: false })
    expect(cards('#library')).toHaveLength(3)
    expect(host.querySelectorAll('[data-ready-made] :is(button, [role="button"])')).toHaveLength(0)
  }, 30_000)
})

describe('the colors and letters', () => {
  const ask = () => click(button('Use the colors and letters of Furniture', $('#library')))
  const dialog = () => document.querySelector('dialog, [role="dialog"], [role="alertdialog"]') as HTMLElement
  const furniture = presetLook(PRESET_COMBINATIONS[2] as never)

  it('change only after a yes, reach the canvas at once, and can be taken back under Style', async () => {
    await open([HERO])
    canvas.overrides.mockClear()
    canvas.theme.mockClear()
    await ask()
    expect(document.body.textContent).toContain('Use the colors and letters of “Furniture”?')
    expect(sent).toEqual([])
    await click(button('Use them'))
    expect(sent).toHaveLength(1)
    expect(templateSwitchSchema.parse(sent[0])).toMatchObject({ themeId: 'furniture-warm', overrides: furniture.overrides, rearrangeBlocks: false })
    expect(canvas.theme).toHaveBeenLastCalledWith('furniture-warm')
    expect(canvas.overrides).toHaveBeenLastCalledWith(furniture.overrides)
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('colors and letters of Furniture'), 'success')
    // the page itself is as it was
    expect(types()).toEqual(['Hero'])

    await click(button('Go back to the look before', $('#style')))
    expect(sent[1]).toMatchObject({ themeId: 'lighting-studio', overrides: { color: { primary: '#123456' } } })
    expect(canvas.theme).toHaveBeenLastCalledWith('lighting-studio')
  })

  it('say so when they could not be saved, and leave everything as it was', async () => {
    await open([HERO])
    canvas.overrides.mockClear()
    canvas.theme.mockClear()
    refuse = 500
    await ask()
    await click(button('Use them'))
    expect(dialog().textContent).toContain('Your look is unchanged')
    expect(canvas.overrides).not.toHaveBeenCalled()
    expect(canvas.theme).not.toHaveBeenCalled()
  })
})

it('stand in the panel of combinations too, with a picture, above the shop’s own', async () => {
  shop.saved = [{ id: 'mine', name: 'Mine', blocks: [HERO] }]
  await open([HERO, TEXT], { uiLocale: 'zh-CN' })
  await act(async () => store().dispatch({ type: 'setUi', ui: { plugin: { current: 'combinations' } } }))
  await settle(200)
  expect(cards('#panel')).toEqual(['demo1', 'demo2', 'demo3'])
  expect(inside('#panel', 'demo2').children).toHaveLength(7)
  const list = [...host.querySelectorAll('#panel [data-ready-made], #panel [data-combination]')]
  expect(list.at(-1)?.getAttribute('data-combination')).toBe('mine')
  await click(button('查看全部 20 个', $('#panel')))
  expect(cards('#panel')).toHaveLength(20)
  await click(button('加到页面: 陶瓷', $('#panel')))
  expect(types()).toEqual(['Hero', 'RichText', ...D.split(' ')])
})
