// @vitest-environment happy-dom
// C3-CANVAS-REAL-LOOK: the editor canvas shows every block with the storefront's own markup and stylesheet.
// The published page (real static compiler) is the yardstick: whatever it puts on the page, the canvas has to show.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { compileStaticSiteRelease, SITE_CHROME } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { buildCanvasCss, buildThemeCss } from '@platform/renderer/storefront-css'
import type { BlockDefinition, PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { canvasSiteAction } from '@/app/editor/canvas-site-action'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { defaultBaseTheme, renderBlockPreview } from '@/editor/block-preview'
import { buildPuckConfig } from '@/editor/puck-config'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

type Props = Record<string, unknown>
const CONTAINERS = ['Section', 'Columns', 'Grid']
const LEAVES = FULL_BLOCK_REGISTRY.list().filter((def) => !CONTAINERS.includes(def.type))
const FACT = '11111111-1111-4111-8111-111111111111'

/** The block as a merchant would have filled it in: every free text is their own, so publishing leaves nothing out */
function filled(def: BlockDefinition): Props {
  const props = structuredClone(def.defaults) as Props
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') {
        ;(node as Props)[key] = `${value} Q`
        if (!def.props.safeParse(props).success) (node as Props)[key] = value
      } else visit(value)
    }
  }
  visit(props)
  for (const key of ['title', 'headline', 'text', 'caption', 'intro']) {
    if (props[key] !== undefined) continue
    props[key] = `Own ${key}`
    if (!def.props.safeParse(props).success) delete props[key]
  }
  return props
}

const cases = LEAVES.flatMap((def) =>
  (def.variants ?? [undefined]).map((variant, n) => ({
    def,
    variant,
    id: `${def.type.toLowerCase()}-${n}`,
    props: { ...filled(def), id: `${def.type.toLowerCase()}-${n}`, _v: def.version, ...(variant ? { _variant: variant } : {}) } as Props,
  })),
)

/** The published site with these blocks on its home page */
function publish(blocks: readonly { type: string; props: Props }[]) {
  const demo = buildDemoCompileInput()
  // no menu saved: the blocks are compared for what they hold themselves, as they are drawn before the site is read
  const settings = { ...demo.site.settings, header: { ...demo.site.settings.header, nav: [] } }
  const input = { ...demo, site: { ...demo.site, settings } }
  const home = input.site.pages.find((p) => p.type === 'HOME')
  const doc = home?.document as { locales: Record<string, PageData> }
  for (const locale of Object.keys(doc.locales)) {
    const page = doc.locales[locale] as PageData
    doc.locales[locale] = { ...page, content: [...page.content.filter((b) => b.type === 'InquiryForm'), ...blocks] as PageData['content'] }
  }
  const { files } = compileStaticSiteRelease({ ...input, theme: defaultBaseTheme() }, FULL_BLOCK_REGISTRY)
  const html = (files['index.html']?.content ?? '').replace(/<head>[\s\S]*?<\/head>/, '')
  return { files, doc: new DOMParser().parseFromString(html, 'text/html') }
}

const canvas = (def: BlockDefinition, props: Props) =>
  renderToStaticMarkup(
    renderBlockPreview({
      def,
      props,
      locale: 'en',
      factValues: { [FACT]: 'ISO 9001:2015' },
      required: false,
      depth: 1,
      containerTypes: CONTAINERS,
      defaultTheme: defaultBaseTheme(),
    }) as never,
  )

/** What only the site around the block knows: entry animation marks, picture files, the address to share, the page's form anchor
 *  and the assistant's name (the last is checked with the loaded site below) */
function comparable(el: Element): string {
  const copy = el.cloneNode(true) as Element
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of ['src', 'width', 'height', 'loading', 'decoding', 'fetchpriority', 'data-motion-preset']) node.removeAttribute(name)
    if (node.hasAttribute('class'))
      node.setAttribute(
        'class',
        (node.getAttribute('class') ?? '')
          .split(' ')
          .filter((c) => c && !c.startsWith('motion-preset-'))
          .join(' '),
      )
    if (node.getAttribute('aria-label')?.startsWith('Share on')) node.setAttribute('href', 'share')
    if (node.hasAttribute('data-chat-open')) node.textContent = ''
  }
  if (copy.classList.contains('block-inquiry-form')) copy.id = ''
  return copy.outerHTML
}

const Slot = ({ className }: { className?: string }) => h('div', { className, 'data-slot': '' })

describe('every block on the canvas is the published block', () => {
  const published = new Map<string, Element>()
  beforeAll(() => {
    for (let at = 0; at < cases.length; at += 100) {
      const { doc } = publish(cases.slice(at, at + 100).map(({ def, props }) => ({ type: def.type, props })))
      for (const { id } of cases.slice(at, at + 100)) {
        const el = doc.getElementById(id)
        if (el) published.set(id, el)
      }
    }
  })

  it('covers every block and every declared style', () => {
    const types = FULL_BLOCK_REGISTRY.list().map((def) => def.type)
    expect(types.length).toBeGreaterThanOrEqual(63)
    expect([...new Set(cases.map((c) => c.def.type)), ...CONTAINERS].sort()).toEqual([...types].sort())
    // publishing leaves a block out while it has no pictures, records or logos to show; every other one is compared
    const compared = new Set(cases.filter((c) => published.has(c.id)).map((c) => c.def.type))
    expect(compared.size).toBeGreaterThanOrEqual(53)
  })

  it.each(cases)('$def.type $variant', ({ def, props, id }) => {
    const host = document.createElement('div')
    host.innerHTML = canvas(def, props)
    const block = host.querySelector(`[data-block-type="${def.type}"]`)
    expect(block).not.toBeNull()
    const drawn = block?.querySelector('.ec-html > *')
    const live = published.get(id)
    if (!live) {
      // nothing on the website: the canvas says so and names the block, so that it can still be picked and filled in
      if (!drawn) expect(block?.querySelector('[data-block-empty]')?.textContent).toContain(def.label.en)
      return
    }
    expect(drawn && comparable(drawn)).toBe(comparable(live))
  })

  it.each(CONTAINERS)('%s: the same element and classes around the live drop zones', (type) => {
    const def = FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
    const inner = { type: 'RichText', props: { ...filled(FULL_BLOCK_REGISTRY.get('RichText') as BlockDefinition), id: 'inner', _v: 1 } }
    const slots = Object.fromEntries((def.slots ?? []).map((slot, n) => [slot, n === 0 ? [inner] : []]))
    const own = {
      ...def.defaults,
      id: 'box',
      _v: 1,
      ...(type === 'Section' ? { background: 'primary', width: 'wide', padding: 'compact' } : {}),
      ...(type === 'Grid' ? { title: 'T', columns: 4, gap: 'lg' } : {}),
    }
    const live = publish([{ type, props: { ...own, ...slots } }]).doc.getElementById('box') as Element
    const host = document.createElement('div')
    host.innerHTML = canvas(def, { ...own, ...Object.fromEntries((def.slots ?? []).map((slot) => [slot, Slot])) })
    const drawn = host.querySelector(`[data-block-type="${type}"] > :not(.ec-badge-row)`) as Element
    expect(drawn.tagName).toBe(live.tagName)
    for (const name of live.classList) expect([...drawn.classList]).toContain(name)
    if (type === 'Grid') {
      expect(drawn.getAttribute('data-gap')).toBe(live.getAttribute('data-gap'))
      expect(drawn.querySelector('[data-slot]')?.className).toBe(live.querySelector('h2 + *')?.className)
    }
  })
})

describe('the storefront stylesheet reaches the canvas', () => {
  it('is the published stylesheet, set on the canvas instead of the page, without entry animations', () => {
    const { files } = publish([])
    // a size with a factor that defaults to 1 is the same size
    const plain = (sheet: string) => sheet.replace(/calc\((\S+) \* var\(--[\w-]+, 1\)\)/g, '$1')
    const live = plain(files[Object.keys(files).find((path) => /^assets\/site\..*\.css$/.test(path)) ?? '']?.content ?? '')
    const css = plain(buildCanvasCss(defaultBaseTheme(), undefined, '.page'))
    for (const type of FULL_BLOCK_REGISTRY.list().map((def) => def.type.replace(/(?<=[a-z])[A-Z]/g, '-$&').toLowerCase()))
      expect(css.includes(`.block-${type}`), type).toBe(live.includes(`.block-${type}`))
    const rules = css.split('\n')
    expect(rules.length).toBeGreaterThan(200)
    for (const rule of rules) if (!rule.startsWith('.page {')) expect(live).toContain(rule)
    expect(css).not.toMatch(/^(:root|body|html)\b/m)
    expect(css).not.toContain('@keyframes')
  })

  it('lays out sections, grids and spacers on the published page as set in the editor', () => {
    const css = buildThemeCss(defaultBaseTheme(), buildDemoCompileInput().site.settings)
    for (const rule of [
      '.block-section.bg-surface',
      '.block-section.bg-primary',
      '.block-section.pad-none',
      '.block-section.width-full',
      '.block-grid.cols-4',
      '.block-grid[data-gap="lg"]',
      '.spacer-xl',
    ])
      expect(css).toContain(`${rule} `)
  })

  it('runs in the browser: neither the markup nor the stylesheet pulls in a node module', () => {
    const src = resolve(import.meta.dirname, '../../renderer/src')
    const seen = new Set<string>()
    const visit = (file: string): void => {
      if (seen.has(file)) return
      seen.add(file)
      expect(existsSync(file), file).toBe(true)
      for (const [, names, from = ''] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+([^'"]*?)\s*from\s+'([^']+)'/gm)) {
        if (names?.startsWith('type ')) continue
        expect(from, file).not.toMatch(/^node:/)
        if (from.startsWith('.')) visit(resolve(dirname(file), from))
      }
    }
    for (const entry of ['block-html.ts', 'storefront-css.ts', 'unfilled-examples.ts']) visit(resolve(src, entry))
    expect(seen.size).toBeGreaterThan(5)
  })
})

describe('what a block shows of the rest of the site', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(window as unknown as { happyDOM: { setViewport(s: object): void } }).happyDOM.setViewport({ width: 1440, height: 900 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  const show = (node: ReactNode) => act(async () => root.render(node))
  const settle = (ms = 300) => act(async () => new Promise<void>((done) => setTimeout(done, ms)))

  const site: CanvasSite = {
    attachmentCopy: {} as CanvasSite['attachmentCopy'],
    basketAddLabel: 'Add to Basket',
    chatCopy: { dialogTitle: 'Chat', welcomeMessage: 'Hello', launcherLabel: 'Ask' },
    records: {
      settings: { defaultLocale: 'en', contact: { whatsapp: '+6591234567' }, header: { inquiryButton: { enabled: true, label: { en: 'Get a price' } } } },
      pages: [],
      products: [
        {
          id: 'p1',
          sku: 'S1',
          name: 'Track light 20 W',
          summary: 'MOQ 50',
          image: { assetId: FACT, alt: 'Lamp' },
          detailHref: '/products/p1',
          categoryIds: ['c1'],
        },
      ],
      productSpecRows: { p1: [{ label: 'Beam angle', value: '24°' }] },
      certificateNames: ['CE LVD'],
      inquiryHref: '/contact#inquiry',
    },
  }
  const draw = (type: string, props: Props, locale: 'en' | 'zh-CN' = 'en') => {
    const cfg = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'zh-CN', factValues: { [FACT]: 'ISO 9001:2015' }, baseTheme: defaultBaseTheme() })
    const def = FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
    return h(CanvasSiteProvider, {
      locale,
      load: async () => site,
      // biome-ignore lint/correctness/noChildrenProp: createElement keeps the typed props together
      children: (cfg.root?.render as (p: object) => ReactNode)({
        children: h('div', null, cfg.components[type]?.render({ ...def.defaults, id: 'b1', ...props } as never)),
      }),
    })
  }

  it('shows the real products of a grid, and says when none matches', async () => {
    await show(draw('ProductGrid', { source: { kind: 'category', categoryId: 'c1' }, showInquiryButton: true }))
    await settle(0)
    expect(host.querySelector('.card h3')?.textContent).toBe('Track light 20 W')
    expect(host.querySelector('.card-img')?.getAttribute('src')).toBe('/api/merchant/assets/11111111111141118111111111111111/content')
    expect(host.querySelector('[data-product-inquiry-link]')?.textContent).toBe('Get a price')
    await show(draw('ProductGrid', { source: { kind: 'category', categoryId: 'none' } }))
    expect(host.querySelector('[data-block-empty="products"]')).not.toBeNull()
  })

  it('shows product specifications, certificates in force and bound facts', async () => {
    await show(draw('SpecTable', { source: { kind: 'product', productId: 'p1' } }))
    await settle(0)
    expect(host.querySelector('th')?.textContent).toBe('Beam angle')
    await show(draw('CertificateWall', { source: { kind: 'all' } }))
    expect(host.querySelector('.cert-list li')?.textContent).toBe('CE LVD')
    await show(draw('FactoryStats', { items: [{ label: 'Quality', value: { $fact: FACT }, icon: 'award' }] }))
    expect(host.querySelector('dd')?.textContent).toBe('ISO 9001:2015')
    await show(draw('ChatLauncher', {}))
    expect(host.querySelector('[data-chat-open]')?.textContent).toBe('Ask')
  })

  it("speaks the page's language, not the editor's", async () => {
    await show(draw('InquiryForm', {}, 'en'))
    expect(host.querySelector('label')?.textContent).toBe(SITE_CHROME.en.name)
    await show(draw('InquiryForm', {}, 'zh-CN'))
    expect(host.querySelector('label')?.textContent).toBe(SITE_CHROME['zh-CN'].name)
  })

  it('never follows a link or sends a form from the canvas', async () => {
    await show(draw('Hero', { primaryAction: { label: 'Go', link: { kind: 'url', href: 'https://example.com' } } }))
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    host.querySelector('.hero-actions a')?.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
  })

  it('keeps the same nodes while the words are the same, so pictures are not read again', async () => {
    await show(draw('Hero', { headline: 'One' }))
    const node = host.querySelector('.block-hero')
    await show(draw('Hero', { headline: 'One' }))
    expect(host.querySelector('.block-hero')).toBe(node)
    await show(draw('Hero', { headline: 'Two' }))
    expect(host.querySelector('.block-hero h1')?.textContent).toBe('Two')
  })

  describe('with a stored site', () => {
    let tdb: TestDb
    beforeAll(async () => {
      tdb = await createTestDb()
      const db = createEntryDb(tdb.appDriver, 'admin')
      env.getDb.mockResolvedValue(db)
      const shop = { tenantId: randomUUID(), userId: randomUUID() }
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, 'canvas-look', 'Canvas Look Lighting', 'Canvas Look Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [shop.tenantId],
        )
        await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@canvas-look.test', 'Owner')", [shop.userId])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
        await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
      })
      env.session = shop
      await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    }, 120_000)
    afterAll(async () => tdb?.close())

    it('reads the site the way the preview does, and sends the browser only what blocks show', async () => {
      const read = await canvasSiteAction('en')
      expect(read?.records?.settings.defaultLocale).toBe('en')
      expect(read?.records?.pages.map((p) => p.route)).toContain('/')
      expect(Object.keys(read?.records?.settings ?? {}).sort()).toEqual(['contact', 'defaultLocale', 'header'])
      expect(read?.attachmentCopy.basketAttachmentsTitle).toBeTruthy()
      expect(JSON.parse(JSON.stringify(read))).toEqual(read)
    })

    it('opens the real editor with every stored block drawn by the storefront', async () => {
      const loaded = await loadHomeDraft((await env.getDb()) as never, env.session, 'en')
      if (loaded.status !== 'ok' || !loaded.page) throw new Error('no home draft')
      const page = loaded.page
      await show(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
          h(CanvasSiteProvider, {
            locale: 'en',
            load: canvasSiteAction,
            // biome-ignore lint/correctness/noChildrenProp: createElement keeps the typed props together
            children: h(EditorClient, {
              locale: 'en',
              uiLocale: 'en',
              initialPage: page,
              requiredBlockIds: requiredBlockIdsOf(page),
              factValues: loaded.factValues,
            }),
          }),
        ),
      )
      await settle(1500)
      const frame = host.querySelector('iframe')
      const inside: ParentNode = frame?.contentDocument?.querySelector('[data-editor-canvas]') ? (frame.contentDocument as Document) : host
      const drawn = [...inside.querySelectorAll('[data-puck-component]')].map((el) => el.getAttribute('data-puck-component'))
      expect(drawn).toEqual(page.content.map((b) => b.props.id))
      for (const el of inside.querySelectorAll('[data-puck-component] > [data-block-type]'))
        expect(el.innerHTML, el.getAttribute('data-block-type') ?? '').toMatch(/class="(?:ec-html site-main|block-)/)
    }, 60_000)
  })
})
