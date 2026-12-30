// @vitest-environment happy-dom
// C3-DEAD-VARIANTS: choosing another style, products or a number of columns in the editor has to change what a buyer sees.
// A look is the published markup plus every declaration of the published stylesheet that applies to it, element by element.
import { randomUUID } from 'node:crypto'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { compileIncrementalSiteRelease } from '@platform/renderer/incremental'
import type { BlockDefinition, PageData } from '@platform/sitespec'
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))

import { defaultBaseTheme, renderBlockPreview } from '@/editor/block-preview'
import { type CanvasSite, CanvasSiteProvider, useCanvasSiteRequest } from '@/editor/storefront-block'
import { readCanvasSite } from '@/server/canvas-site'
import { generateOnboardingDraft } from '@/server/onboarding-generate'

type Props = Record<string, unknown>
const PICTURE = { assetId: '22222222-2222-4222-8222-222222222222', alt: 'Track light' }
const CONTENT: Record<string, Props> = {
  Header: { brandName: 'Northlight', sticky: true, showLanguageSwitcher: true, showSearch: false },
  CategoryGrid: {
    title: 'What we make',
    columns: 3,
    items: [
      { categoryId: '33333333-3333-4333-8333-333333333333', name: 'Track lights', summary: 'For shops', image: PICTURE },
      { categoryId: '44444444-4444-4444-8444-444444444444', name: 'Panel lights' },
    ],
  },
}

const NAV = [
  {
    label: { en: 'Products', 'zh-CN': '产品' },
    children: [
      { label: { en: 'Track & spot', 'zh-CN': '轨道灯' }, link: { kind: 'category' as const, categoryId: PICTURE.assetId } },
      { label: { en: 'Panels' }, link: { kind: 'url' as const, href: 'https://example.com/panels' } },
    ],
  },
  { label: { en: 'Contact', 'zh-CN': '联系我们' }, link: { kind: 'url' as const, href: 'mailto:sales@example.com' } },
]
const product = (n: number, name = `Lamp ${n}`) => ({
  id: `5555555${n}-5555-4555-8555-555555555555`,
  sku: `S${n}`,
  name,
  summary: `${n}0 W`,
  image: n === 1 ? PICTURE : null,
  detailHref: '/contact',
})
const PRODUCTS = [1, 2, 3, 4].map((n) => product(n))
const idOf = (n: number) => product(n).id

/** The demo site with a two-level menu, four products and one block of ours on the home page */
function siteWith(type: string, variant: string | undefined, props: Props, products = PRODUCTS) {
  const demo = buildDemoCompileInput()
  const settings = { ...demo.site.settings, header: { ...demo.site.settings.header, nav: NAV } }
  const input = { ...demo, products, theme: defaultBaseTheme(), site: { ...demo.site, settings } }
  const doc = input.site.pages.find((p) => p.type === 'HOME')?.document as { locales: Record<string, PageData> }
  for (const key of Object.keys(doc.locales)) {
    const page = doc.locales[key] as PageData
    const own = { type, props: { ...props, id: 'own', _v: FULL_BLOCK_REGISTRY.get(type)?.version, ...(variant ? { _variant: variant } : {}) } }
    doc.locales[key] = { ...page, content: [...page.content.filter((b) => b.type === 'InquiryForm'), own] as PageData['content'] }
  }
  return input
}

function publish(type: string, variant?: string, props: Props = CONTENT[type] ?? {}, locale: 'en' | 'zh-CN' = 'en') {
  const { files } = compileStaticSiteRelease(siteWith(type, variant, props), FULL_BLOCK_REGISTRY)
  const css = files[Object.keys(files).find((path) => /^assets\/site\..*\.css$/.test(path)) ?? '']?.content ?? ''
  const html = (files[locale === 'en' ? 'index.html' : `${locale}/index.html`]?.content ?? '').replace(/<head>[\s\S]*?<\/head>/, '')
  const block = new DOMParser().parseFromString(html, 'text/html').getElementById('own') as HTMLElement
  return { block, css, files }
}

/** [selector, declarations] of every plain rule; `color: inherit` alone is what an element does anyway */
const rulesOf = (css: string): [string, string][] =>
  [...css.matchAll(/^([^@{}\n]+) \{ ([^{}\n]+) \}$/gm)]
    .map(([, selector = '', declarations = '']) => [selector, declarations] as [string, string])
    .filter(([selector, d]) => !selector.includes('::') && d !== 'color: inherit;')

function look(type: string, variant: string): string {
  const { block, css } = publish(type, variant)
  const rules = rulesOf(css)
  const seen = [block, ...block.querySelectorAll('*')].map((el) =>
    [el.tagName, el === block ? '' : el.className, ...rules.filter(([selector]) => el.matches(selector)).map(([, declarations]) => declarations)].join('|'),
  )
  return seen.join('\n')
}

describe('every style of these blocks looks like none of the others', () => {
  it.each([
    ['Header', ['classic', 'mega-menu', 'transparent', 'with-search']],
    ['CategoryGrid', ['tiles', 'icon-list', 'large', 'sidebar']],
  ])('%s', (type, variants) => {
    const looks = new Map(variants.map((variant) => [look(type, variant), variant]))
    expect([...looks.values()]).toEqual(variants)
  })
})

describe('Header block', () => {
  it('mega menu lists the saved menu with its second level, in the page language', () => {
    const nav = publish('Header', 'mega-menu').block.querySelector('nav')
    expect(nav?.getAttribute('aria-label')).toBe('Northlight')
    const columns = [...(nav?.querySelectorAll('ul > li') ?? [])].filter((li) => li.parentElement?.parentElement === nav)
    expect(columns.map((li) => li.firstElementChild?.textContent)).toEqual(['Products', 'Contact'])
    expect(columns[0]?.firstElementChild?.tagName).toBe('STRONG')
    expect([...(columns[0]?.querySelectorAll('li a') ?? [])].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Track & spot', `/categories/${PICTURE.assetId}`],
      ['Panels', 'https://example.com/panels'],
    ])
    expect(columns[1]?.querySelector('a')?.getAttribute('href')).toBe('mailto:sales@example.com')
    const zh = publish('Header', 'mega-menu', CONTENT.Header, 'zh-CN').block.querySelector('nav')
    // a label not translated yet falls back to the site's own language
    expect(zh?.textContent).toBe('产品轨道灯Panels联系我们')
  })

  it('search style has a working search form in the page language', () => {
    const { block } = publish('Header', 'with-search')
    const form = block.querySelector('search form')
    expect([form?.getAttribute('method'), form?.getAttribute('action')]).toEqual(['get', '/search'])
    const input = form?.querySelector('input[type="search"]')
    expect(input?.getAttribute('name')).toBe('q')
    expect(form?.querySelector('label')?.getAttribute('for')).toBe(input?.id)
    expect(publish('Header', 'with-search', CONTENT.Header, 'zh-CN').block.querySelector('form')?.getAttribute('action')).toBe('/zh-CN/search')
  })

  it('the other styles have neither, and only transparent has no bar of its own', () => {
    for (const variant of ['classic', 'centered', 'split', 'transparent']) expect(publish('Header', variant).block.querySelector('nav, search')).toBeNull()
    const bar = (variant: string) => {
      const { block, css } = publish('Header', variant)
      return rulesOf(css).some(([selector, declarations]) => block.matches(selector) && declarations.includes('background: var(--color-surface)'))
    }
    expect(['classic', 'mega-menu', 'with-search', 'transparent'].map(bar)).toEqual([true, true, true, false])
  })
})

describe('Category grid', () => {
  it('every style shows every name, summary and picture the merchant entered', () => {
    for (const variant of ['tiles', 'icon-list', 'large', 'sidebar']) {
      const { block, css } = publish('CategoryGrid', variant)
      expect([...block.querySelectorAll('.card h3')].map((el) => el.textContent)).toEqual(['Track lights', 'Panel lights'])
      expect(block.querySelector('.card p')?.textContent).toBe('For shops')
      expect(block.querySelectorAll('.card-img')).toHaveLength(1)
      const hidden = [...block.querySelectorAll('*')].some((el) => rulesOf(css).some(([selector, d]) => d.includes('display: none') && el.matches(selector)))
      expect(hidden, variant).toBe(false)
    }
  })
})

describe('Category grid columns', () => {
  const columnsOf = (variant: string, columns: number) => {
    const { block, css } = publish('CategoryGrid', variant, { ...CONTENT.CategoryGrid, columns })
    const grid = block.querySelector('.card-grid') as Element
    const wide = /^@media \(min-width: 56rem\) \{ (.*card-grid\.cols-.*) \}$/m.exec(css)?.[1] ?? ''
    return [...wide.matchAll(/([^{}]+) \{ grid-template-columns: repeat\((\d)/g)]
      .filter(([, selector = '']) => grid.matches(selector.trim()))
      .map(([, , n]) => Number(n))
  }
  it.each(['tiles', 'icon-list', 'large'])('%s shows as many columns as set on a wide screen', (variant) => {
    for (const columns of [2, 3, 4]) expect(columnsOf(variant, columns)).toEqual([columns])
  })
  it('sidebar is one narrow list whatever the setting', () => {
    expect(columnsOf('sidebar', 4)).toEqual([])
  })
})

describe('Related products', () => {
  const picked = { title: 'Goes with it', limit: 3, productIds: [idOf(3), randomUUID(), idOf(1), idOf(3), idOf(4), idOf(2)] }

  it('shows the picked products that are on sale, in the order picked, up to the limit', () => {
    const { block } = publish('RelatedProducts', undefined, picked)
    expect(block.querySelector('h2')?.textContent).toBe('Goes with it')
    expect([...block.querySelectorAll('.card')].map((el) => el.getAttribute('data-product-id'))).toEqual([idOf(3), idOf(1), idOf(4)])
    expect(block.querySelector('.card a')?.getAttribute('href')).toBe('/contact')
    expect(publish('RelatedProducts', undefined, { ...picked, limit: 1 }).block.querySelectorAll('.card')).toHaveLength(1)
    expect(publish('RelatedProducts', undefined, { ...picked, productIds: [] }).block.querySelectorAll('.card')).toHaveLength(0)
  })

  it('draws them as a product grid draws hand-picked products', () => {
    const grid = publish('ProductGrid', 'image-top', {
      source: { kind: 'manual', productIds: picked.productIds },
      limit: 3,
      columns: 3,
      showInquiryButton: false,
    })
    expect(publish('RelatedProducts', undefined, picked).block.querySelector('.card-grid')?.innerHTML).toBe(grid.block.querySelector('.card-grid')?.innerHTML)
  })

  it('site search finds the page by the products on it', () => {
    const { files } = publish('RelatedProducts', undefined, picked)
    const index = Object.entries(files).filter(([path]) => /search.*\.json$/.test(path))
    expect(index.some(([, file]) => file.content.includes('Lamp 3'))).toBe(true)
    expect(index.some(([, file]) => file.content.includes('Lamp 2'))).toBe(false)
  })

  it('a product renamed since the last publish is renamed on the page', () => {
    const before = siteWith('RelatedProducts', undefined, picked)
    const after = siteWith(
      'RelatedProducts',
      undefined,
      picked,
      PRODUCTS.map((p) => (p.id === idOf(1) ? product(1, 'Renamed lamp') : p)),
    )
    const next = compileIncrementalSiteRelease(compileStaticSiteRelease(before, FULL_BLOCK_REGISTRY), before, after, FULL_BLOCK_REGISTRY)
    expect(next.artifact.files['index.html']?.content).toContain('Renamed lamp')
    expect(next.artifact.files['index.html']?.content).not.toContain('Lamp 1')
  })
})

describe("a block's own text style and device settings", () => {
  it.each([
    ['Header', 'mega-menu', CONTENT.Header],
    ['Header', 'transparent', CONTENT.Header],
    ['Header', 'with-search', CONTENT.Header],
    ['CategoryGrid', 'icon-list', CONTENT.CategoryGrid],
    ['CategoryGrid', 'large', CONTENT.CategoryGrid],
    ['CategoryGrid', 'sidebar', CONTENT.CategoryGrid],
    ['RelatedProducts', undefined, { title: 'More', limit: 2, productIds: [idOf(1)] }],
  ])('%s %s', (type, variant, props) => {
    const { block, css } = publish(type, variant, { ...props, _style: { color: '#0a5c36', fontSize: 24 }, _devices: { phone: { hide: true } } })
    expect(block.getAttribute('style')).toContain('color:#0a5c36')
    expect(block.getAttribute('data-hide-on')).toBe('phone')
    // nothing in the block, buttons and fields aside, sets a color or a size of its own that the block's could not reach
    for (const el of block.querySelectorAll('*')) {
      if (el.closest('.btn, input')) continue
      for (const [selector, declarations] of rulesOf(css).filter(([rule]) => el.matches(rule))) {
        expect(/(?:^|; )color: (?!inherit|var\(--color-text-muted\))[^;]+/.exec(declarations)?.[0], selector).toBeUndefined()
        expect(/font-size: [\d.]+rem/.exec(declarations)?.[0], selector).toBeUndefined()
      }
    }
  })
})

/** The canvas asks for the site once it is on screen */
function Ask({ children }: { children?: ReactNode }): ReactNode {
  useCanvasSiteRequest()
  return children
}

describe('the editor canvas', () => {
  const drawn = async (type: string, variant: string | undefined, props: Props, site: CanvasSite) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    const root = createRoot(host)
    const def = FULL_BLOCK_REGISTRY.get(type) as BlockDefinition
    const block = renderBlockPreview({
      def,
      props: { ...props, id: 'own', _v: def.version, ...(variant ? { _variant: variant } : {}) },
      locale: 'en',
      factValues: {},
      required: false,
      depth: 1,
      containerTypes: [],
      defaultTheme: defaultBaseTheme(),
    }) as ReactNode
    await act(async () => root.render(createElement(CanvasSiteProvider, { locale: 'en', load: async () => site } as never, createElement(Ask, null, block))))
    const html = host.querySelector('#own .container, #own.container')?.innerHTML
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
    return html
  }
  const site = {
    attachmentCopy: {},
    basketAddLabel: '',
    chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
    records: {
      settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} }, nav: NAV } },
      pages: [],
      products: PRODUCTS.map((p) => ({ ...p, image: null })),
      productSpecRows: {},
      certificateNames: [],
      inquiryHref: null,
    },
  } as unknown as CanvasSite

  it('shows the saved menu and the picked products as the published page does', async () => {
    expect(await drawn('Header', 'mega-menu', CONTENT.Header as Props, site)).toBe(publish('Header', 'mega-menu').block.querySelector('.container')?.innerHTML)
    const picked = { title: 'More', limit: 2, productIds: [idOf(4), idOf(2), idOf(3)] }
    expect(await drawn('RelatedProducts', undefined, picked, site)).toBe(publish('RelatedProducts', undefined, picked).block.innerHTML)
  })

  describe('with a stored site', () => {
    let tdb: TestDb
    afterAll(async () => tdb?.close())
    beforeAll(async () => {
      tdb = await createTestDb()
      env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    }, 120_000)

    it('reads the menu saved in the site settings', async () => {
      const shop = { tenantId: randomUUID(), userId: randomUUID() }
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, 'dead-variants', 'Dead Variants', 'Dead Variants', 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [shop.tenantId],
        )
        await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@dead-variants.test', 'Owner')", [shop.userId])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
        await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
      })
      await generateOnboardingDraft(await env.getDb(), shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
      const read = await readCanvasSite(shop as never, 'en')
      expect(read.records?.settings.header.nav?.length).toBeGreaterThan(0)
      expect(await drawn('Header', 'mega-menu', CONTENT.Header as Props, read)).toContain('class="mega-menu"')
    }, 60_000)
  })
})
