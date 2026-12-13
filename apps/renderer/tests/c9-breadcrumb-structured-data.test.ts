import type { Link, PageDocument, SitePageInput } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, compileIncrementalSiteRelease, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const registry = createStaticSiteRenderer().fullBlockRegistry
const id = '00000000-0000-4000-8000-00000000d199'
const kind = 'https://schema.org/BreadcrumbList'

type Options = {
  trust?: 'T0' | 'T2'
  noindexCurrent?: boolean
  noindexParentZh?: boolean
  empty?: boolean
  parentLink?: Link
  target?: 'TERMS' | 'NOT_FOUND' | 'PRODUCT'
}

function input(o: Options = {}): CompileInput {
  const initial = buildDemoCompileInput()
  const target = o.target ?? 'TERMS'
  const pages = structuredClone(initial.site.pages) as SitePageInput[]
  const parent = pages.find((p) => p.type === 'PRIVACY')
  if (!parent) throw Error('Missing synthetic ancestor')
  if (target === 'PRODUCT') pages.push({ ...parent, type: 'PRODUCT', route: '/products/:slug', id, document: structuredClone(parent.document) })
  for (const p of pages) {
    const doc = p.document as PageDocument
    for (const locale of ['en', 'zh-CN'] as const) {
      const d = doc.locales[locale]
      if (!d) throw Error('Missing example language')
      const chinese = locale === 'zh-CN'
      if (p.id === parent.id && chinese && o.noindexParentZh) d.root.props.noindex = true
      if (p.type !== target) continue
      if (o.noindexCurrent) d.root.props.noindex = true
      d.content.unshift({
        type: 'Breadcrumb',
        props: {
          id: 'buyer-trail',
          _v: 1,
          homeLabel: chinese ? '店铺首页' : 'Store home',
          items: o.empty
            ? []
            : [
                { label: chinese ? '政策' : 'Policies', link: o.parentLink ?? { kind: 'page', pageId: parent.id } },
                { label: chinese ? '条款' : 'Terms detail' },
              ],
        },
      })
    }
  }
  return { ...initial, trustLevel: o.trust ?? 'T2', site: { ...initial.site, pages } }
}

function compile(options?: Options) {
  return compileStaticSiteRelease(input(options), registry).files
}
function trail(html: string) {
  const m = html.match(/<nav\b[^>]*\bid="buyer-trail"[^>]*>[\s\S]*?<\/nav>/)
  if (!m) throw Error('visible breadcrumb nav missing')
  return m[0]
}
function attribute(tag: string, key: string) {
  return new RegExp('\\b' + key + '="([^"]*)"').exec(tag)?.[1]
}
function propTag(html: string, prop: string) {
  return (html.match(/<[^/!][^>]*>/g) ?? []).find((tag) => attribute(tag, 'itemprop') === prop)
}
function inspect(html: string, labels: string[], paths: string[], canonical: string) {
  const nav = trail(html)
  const tags = nav.match(/<[^/!][^>]*>/g) ?? []
  expect(tags.some((t) => attribute(t, 'itemtype') === kind && /\bitemscope\b/.test(t))).toBe(true)
  const items = [...nav.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map((m) => m[0])
  expect(items).toHaveLength(labels.length)
  for (const [i, li] of items.entries()) {
    const item = propTag(li, 'itemListElement') ?? ''
    expect(attribute(item, 'itemtype')).toBe('https://schema.org/ListItem')
    expect(item).toMatch(/\bitemscope\b/)
    expect(li.replace(/<[^>]+>/g, '').trim()).toBe(labels[i])
    const name = propTag(li, 'name') ?? ''
    expect(
      name &&
        li
          .slice(li.indexOf(name) + name.length)
          .replace(/<[^>]+>/g, '')
          .trim(),
    ).toBe(labels[i])
    expect(attribute(propTag(li, 'position') ?? '', 'content')).toBe(String(i + 1))
    const semanticLink = propTag(li, 'item')
    const canonicalItem = semanticLink && (attribute(semanticLink, 'href') ?? attribute(semanticLink, 'itemid') ?? attribute(semanticLink, 'content'))
    if (i < paths.length) {
      const visibleLink = li.match(/<a\b[^>]*>/)?.[0] ?? ''
      expect(new URL(attribute(visibleLink, 'href') ?? 'missing', canonical).pathname).toBe(paths[i])
      expect(new URL(canonicalItem ?? 'missing', canonical).href).toBe(new URL(paths[i] ?? '', canonical).href)
    } else if (semanticLink) {
      expect(new URL(canonicalItem ?? 'missing', canonical).href).toBe(canonical)
    }
  }
  expect(html).not.toMatch(/<script\b[^>]*>[\s\S]*?BreadcrumbList[^<]*<\/script>/)
}

describe('C9: public breadcrumb microdata in the buyer HTML', () => {
  it.each([
    ['terms/index.html', ['Store home', 'Policies', 'Terms detail'], ['/', '/privacy'], '/terms'],
    ['zh-CN/terms/index.html', ['店铺首页', '政策', '条款'], ['/zh-CN', '/zh-CN/privacy'], '/zh-CN/terms'],
  ] as const)('matches visible, localized, ordered names and URLs: %s', (file, labels, paths, current) => {
    const html = compile()[file]?.content ?? ''
    const canonical = input().baseUrl + current
    inspect(html, [...labels], [...paths], canonical)
    expect(html).toContain('rel="canonical" href="' + canonical + '"')
    expect(html).toContain('property="og:url" content="' + canonical + '"')
  })
  it.each([
    ['T0', { trust: 'T0' }, 'terms/index.html'],
    ['page-level noindex', { noindexCurrent: true }, 'terms/index.html'],
    ['404', { target: 'NOT_FOUND' }, '404.html'],
    ['template', { target: 'PRODUCT' }, 'products/:slug/index.html'],
    ['only one visible crumb', { empty: true }, 'terms/index.html'],
    ['external ancestor', { parentLink: { kind: 'url', href: 'https://guide.example.test/policies' } }, 'terms/index.html'],
    ['unpublished product ancestor', { parentLink: { kind: 'product', productId: id } }, 'terms/index.html'],
  ] as const)('keeps the nav, not the schema, for %s', (_label, o, path) => {
    const html = compile(o)[path]?.content ?? ''
    expect(trail(html)).toContain('Store home')
    expect(html).not.toContain(kind)
  })
  it('rechecks a localized ancestor becoming hidden without a route change on an incremental release', () => {
    const previous = input()
    const before = compileStaticSiteRelease(previous, registry)
    const next = input({ noindexParentZh: true })
    const full = compileStaticSiteRelease(next, registry)
    const incremental = compileIncrementalSiteRelease(before, previous, next, registry).artifact
    expect(trail(before.files['zh-CN/terms/index.html']?.content ?? '')).toContain(kind)
    expect(trail(full.files['zh-CN/terms/index.html']?.content ?? '')).not.toContain(kind)
    expect(trail(full.files['terms/index.html']?.content ?? '')).toContain(kind)
    expect(incremental.files['zh-CN/terms/index.html']).toEqual(full.files['zh-CN/terms/index.html'])
    expect(incremental.files['terms/index.html']).toEqual(full.files['terms/index.html'])
  })
})
