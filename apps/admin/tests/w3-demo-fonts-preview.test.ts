// @vitest-environment happy-dom
// A demo looks the same wherever the merchant sees it before it is live: the canvas, the pictures of sections and designs,
// and Preview load the fonts the published site serves, and draw headings in the sizes of the published site.
// A font is counted where a browser would use it: in the document, not inside a shadow root, where @font-face does nothing.
import { DEMO_THEMES } from '@platform/renderer/builtin-demo-themes'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockDefinition, PageData, Theme, ThemeOverrides } from '@platform/sitespec'
import { Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { type El, parsePage, sizeReader } from '../../renderer/tests/w3-font-sizes.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))

import { GET } from '@/app/api/editor-fonts/[family]/[...file]/route'
import { previewAction } from '@/app/editor/actions'
import { previewLinkAction } from '@/app/editor/preview-actions'
import { CanvasRootRender, renderBlockPreview } from '@/editor/block-preview'
import { withBlockStyle } from '@/editor/block-style-field'
import { LookThumbnail } from '@/editor/look-thumbnail'
import { buildPuckConfig } from '@/editor/puck-config'
import { SectionThumbnail } from '@/editor/section-thumbnail'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { openPreviewShop, type PreviewShop } from './preview-shop-fixture'

const NAMES: Readonly<Record<string, string>> = {
  inter: 'Inter',
  'noto-sans': 'Noto Sans',
  'noto-serif': 'Noto Serif',
  'source-sans': 'Source Sans 3',
  'ibm-plex-sans': 'IBM Plex Sans',
  manrope: 'Manrope',
}
const themeOf = (id: string): Theme => {
  const theme = [...DEMO_THEMES, ...ALL_BUILTIN_THEMES].find((t) => t.id === id)
  if (!theme) throw new Error(`no theme ${id}`)
  return theme
}
/** The families a page in this theme is set in; the system font needs none */
const wanted = (theme: Theme, overrides: ThemeOverrides = {}): string[] => {
  const { heading, body } = { ...theme.tokens.font, ...overrides.font }
  return [...new Set([heading, body])].flatMap((font) => NAMES[font] ?? []).sort()
}
const faces = (css: string) => [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, face]) => face as string)
const familyOf = (face: string) => /font-family:\s*["']?([^"';]+)/.exec(face)?.[1] ?? ''

/** The families a document really gets: every stylesheet and every font file it names is asked for at the editor's own address */
async function loadedIn(doc: Document): Promise<string[]> {
  const ask = async (address: string) => {
    const url = new URL(address, 'https://admin.test/')
    const [, family, file] = /^\/api\/editor-fonts\/([^/]+)\/(.+)$/.exec(url.pathname) ?? []
    expect(url.origin, `${address} is somebody else's`).toBe('https://admin.test')
    if (!family || !file) return null
    const answer = await GET(new Request(url), { params: Promise.resolve({ family, file: file.split('/') }) })
    expect(answer.status, address).toBe(200)
    return answer
  }
  const sheets = [...doc.querySelectorAll('style')].map((el) => ({ css: el.textContent ?? '', at: 'https://admin.test/' }))
  for (const link of doc.querySelectorAll('link[rel="stylesheet"]')) {
    const at = new URL(link.getAttribute('href') ?? '', 'https://admin.test/').href
    sheets.push({ css: (await (await ask(at))?.text()) ?? '', at })
  }
  const found = new Set<string>()
  for (const { css, at } of sheets) {
    for (const face of faces(css)) {
      const file = /url\(\s*["']?([^"')]+)/.exec(face)?.[1] as string
      if (!found.has(familyOf(face))) {
        const font = await ask(new URL(file, at).href)
        expect(font?.headers.get('content-type'), file).toBe('font/woff2')
      }
      found.add(familyOf(face))
    }
  }
  return [...found].sort()
}

// ---------------------------------------------------------------- the canvas and the pictures

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const show = async (node: ReactNode) => {
  await act(async () => root.render(node))
  await settle()
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  for (const left of document.querySelectorAll('link, style')) left.remove()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const canvas = (theme: Theme, overrides?: ThemeOverrides, children: ReactNode = h('h1', null, 'Lamps')) =>
  h(CanvasRootRender, { baseTheme: theme, ...(overrides ? { themeOverrides: overrides } : {}) }, children)
const OVERRIDES = [
  ['another heading', 'demo1', { font: { heading: 'inter' } }],
  ['one font for both', 'demo4', { font: { heading: 'inter' } }],
  ['the system font', 'demo3', { font: { heading: 'system', body: 'system' } }],
  ['a font where the demo had the system one', 'demo5', { font: { body: 'noto-sans' } }],
  ['only a colour', 'demo12', { color: { primary: '#ffffff' } }],
] as const

describe('the canvas', () => {
  it.each(DEMO_THEMES.map((theme) => [theme.id, theme] as const))('%s loads the fonts it is set in, and no others', async (_, theme) => {
    await show(canvas(theme))
    expect(await loadedIn(document)).toEqual(wanted(theme))
  })

  it.each(OVERRIDES)('with %s chosen on top loads what the published site serves', async (_, id, overrides) => {
    await show(canvas(themeOf(id), overrides))
    expect(await loadedIn(document)).toEqual(wanted(themeOf(id), overrides))
  })

  it('loads them in the window it is drawn in, which is a frame', async () => {
    const inside = document.implementation.createHTMLDocument('the frame')
    await show(createPortal(canvas(themeOf('demo10')), inside.body))
    expect(await loadedIn(inside)).toEqual(['Noto Sans', 'Noto Serif'])
  })

  it.each(ALL_BUILTIN_THEMES.map((theme) => [theme.id, theme] as const))('%s: a shop without a demo loads nothing, as before', async (_, theme) => {
    await show(canvas(theme))
    expect(await loadedIn(document)).toEqual([])
  })
})

describe('the pictures', () => {
  const HERO = { type: 'Hero', props: { id: 'hero', headline: 'Lamps', media: { kind: 'none' }, align: 'start', _v: 1 } }

  it.each(['demo1', 'demo5', 'demo18', 'demo20'])('of a design, small and large: %s', async (id) => {
    await show(h(LookThumbnail, { sections: [HERO] as never, theme: themeOf(id), locale: 'en', ratio: 'tall' }))
    expect(host.querySelector('[data-look-thumbnail]')?.shadowRoot?.textContent).toContain('Lamps')
    expect(await loadedIn(document)).toEqual(wanted(themeOf(id)))
  })

  it('of a design without a demo load nothing', async () => {
    await show(h(LookThumbnail, { sections: [HERO] as never, theme: themeOf('lighting-studio'), locale: 'en' }))
    expect(host.querySelector('[data-look-thumbnail]')?.shadowRoot?.textContent).toContain('Lamps')
    expect(await loadedIn(document)).toEqual([])
  })

  it.each([
    ['demo1', undefined],
    ['demo20', undefined],
    ['demo1', { font: { heading: 'inter' } }],
    ['lighting-studio', undefined],
  ] as const)('of a section in the library: %s %j', async (id, overrides) => {
    const theme = themeOf(id)
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, {
      locale: 'en',
      requiredBlockIds: [],
      baseTheme: theme,
      ...(overrides ? { themeOverrides: overrides } : {}),
    })
    const picture = h(SectionThumbnail, { type: 'Hero', contentLocale: 'en', content: HERO.props })
    // the canvas itself is not on the screen here: in the editor it is in a frame, whose fonts do not reach this window
    await show(h(Puck, { config, data: { root: { props: {} }, content: [] } as never, iframe: { enabled: false } }, picture))
    expect(host.querySelector('[data-section-thumbnail] > div')?.shadowRoot?.textContent).toContain('Lamps')
    expect(await loadedIn(document)).toEqual(id === 'lighting-studio' ? [] : wanted(theme, overrides))
  })
})

describe('the headings on the canvas', () => {
  const own = (type: string, id: string, props: object = {}) => {
    const def = FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
    return { def, props: { ...(structuredClone(def.defaults) as Record<string, unknown>), ...props, id, _v: def.version } }
  }
  const BLOCKS = [
    own('Hero', 'hero', { headline: 'Lamps' }),
    own('Heading', 'two', { text: 'Made for halls', level: 'h2' }),
    own('Heading', 'three', { text: 'Made for docks', level: 'h3' }),
    own('CtaBanner', 'large', { headline: 'Ask for a sample', _style: { fontSize: 32 } }),
  ]
  const PLACES = ['#hero h1', '#two', '#three', '#large h2']

  it.each(['demo2', 'demo7', 'demo13', 'lighting-studio'])('%s: are as large as on the published page, on every device', async (id) => {
    const theme = themeOf(id)
    const input = buildDemoCompileInput()
    const pages = input.site.pages.map((page) => {
      if (page.type !== 'HOME') return page
      const document = structuredClone(page.document) as { locales: Record<string, PageData> }
      const home = document.locales.en as PageData
      document.locales.en = {
        ...home,
        content: [...BLOCKS.map(({ def, props }) => ({ type: def.type, props })), ...home.content.filter((b) => b.type === 'InquiryForm')] as never,
      }
      return { ...page, document }
    })
    const site = compileStaticSiteRelease({ ...input, theme, site: { settings: { ...input.site.settings, theme: { id } }, pages } }, FULL_BLOCK_REGISTRY)
    const live = await parsePage(String(site.files['index.html']?.content))
    const liveCss = String(site.files[site.hashedCssPath]?.content)

    const blocks = BLOCKS.map(({ def, props }) =>
      h(
        'div',
        { key: props.id },
        withBlockStyle(
          renderBlockPreview({ def, props, locale: 'en', factValues: {}, required: false, depth: 1, containerTypes: [], defaultTheme: theme } as never),
          (props as { _style?: unknown })._style,
          theme.tokens.font.baseSize,
        ),
      ),
    )
    await show(canvas(theme, undefined, h('div', null, blocks)))
    const css = [...host.querySelectorAll('style')].map((el) => el.textContent).join('\n')

    for (const width of [390, 820, 1440]) {
      const [onPage, onCanvas] = [sizeReader(liveCss, width), sizeReader(css, width)]
      for (const place of PLACES) {
        const [a, b] = [live.querySelector(place), host.querySelector(place) as unknown as El | null]
        expect(a && b, `${id} ${place}`).toBeTruthy()
        expect(onCanvas(b as El), `${id} ${place} at ${width}`).toBeCloseTo(onPage(a as El), 1)
      }
    }
    if (id === 'lighting-studio') return
    // and that is the size of the theme: two levels are its scale apart
    const read = sizeReader(css, 1440)
    const [h2, h3] = ['#two', '#three'].map((place) => read(host.querySelector(place) as unknown as El)) as [number, number]
    expect(Math.abs(h2 / h3 / theme.tokens.font.scale - 1), `${id}: ${h2} px and ${h3} px`).toBeLessThan(0.02)
  })
})

// ---------------------------------------------------------------- Preview

describe('the preview of a shop', () => {
  let tdb: TestDb
  let demo: PreviewShop
  let plain: PreviewShop
  beforeAll(async () => {
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
    demo = await openPreviewShop(tdb, db, 'demo-fonts')
    plain = await openPreviewShop(tdb, db, 'plain-fonts')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE site SET settings = jsonb_set(settings, '{theme}', '{"id":"demo1"}') WHERE tenant_id = $1`, [demo.session.tenantId])
    })
  }, 180_000)
  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
  })

  /** The families a preview carries inside, each file whole; nothing is left for the frame to fetch */
  function inside(html: string): string[] {
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(([, css]) => css as string).join('\n')
    for (const face of faces(styles)) {
      const bytes = Buffer.from(/url\(["']?data:font\/woff2;base64,([A-Za-z0-9+/=]+)["']?\)/.exec(face)?.[1] ?? '', 'base64')
      expect(bytes.subarray(0, 4).toString('latin1'), face.slice(0, 80)).toBe('wOF2')
      expect(bytes.readUInt32BE(8)).toBe(bytes.length)
    }
    expect(html.match(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*>/g) ?? []).toEqual([])
    return [...new Set(faces(styles).map(familyOf))].sort()
  }
  const open = async (shop: PreviewShop, overrides: ThemeOverrides = {}) => {
    env.session = shop.session
    const { page, pageId, version } = shop.opened
    const seen = await previewAction(page, 'en', overrides, pageId, version)
    if (!seen.ok) throw new Error(seen.message)
    return inside(seen.html)
  }
  const follow = async (shop: PreviewShop, address: string, overrides: ThemeOverrides = {}) => {
    env.session = shop.session
    const { pageId, version } = shop.opened
    const seen = await previewLinkAction({ pageId, version, locale: 'en', overrides, address })
    if (!seen.ok) throw new Error(`${address}: ${seen.reason}`)
    return inside(seen.html)
  }

  it('carries the fonts of its demo, on the open page and behind links', async () => {
    expect(await open(demo)).toEqual(['Noto Serif', 'Source Sans 3'])
    for (const address of ['/', '/products', '/inquiry-basket']) expect(await follow(demo, address), address).toEqual(['Noto Serif', 'Source Sans 3'])
  }, 120_000)

  it('carries the font the merchant is trying out instead of the one it replaces', async () => {
    expect(await open(demo, { font: { heading: 'inter' } })).toEqual(['Inter', 'Source Sans 3'])
    expect(await follow(demo, '/', { font: { heading: 'inter' } })).toEqual(['Inter', 'Source Sans 3'])
  }, 120_000)

  it('carries none for another shop that has no demo, looked at right after', async () => {
    await open(demo)
    expect(await open(plain)).toEqual([])
    expect(await follow(plain, '/')).toEqual([])
  }, 120_000)
})
