// C5-04/09, PKG-31: inspect actual release HTML, not compiler helpers or unpublished routes.
import { pageDocumentSchema, type SitePageInput } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const renderer = createStaticSiteRenderer()
const origin = 'https://demo.example.test'
// Intentionally neither alphabetical nor default-first.
const order = ['zh-TW', 'en', 'zh-CN'] as const
type Locale = (typeof order)[number]
type Options = {
  primary?: 'en' | 'zh-CN'
  hidden?: readonly Locale[]
  missingTW?: boolean
  home?: boolean
}
const terms = '/buyer/terms'
const copy = { en: 'Sample English terms', 'zh-CN': '示例简体条款', 'zh-TW': '範例繁體條款' }

function fixture(options: Options = {}): CompileInput {
  const input = buildDemoCompileInput()
  const settings = { ...input.site.settings, defaultLocale: options.primary ?? 'en', locales: [...order] }
  const pages: SitePageInput[] = input.site.pages.map((page) => {
    const document = pageDocumentSchema.parse(page.document)
    const target = page.type === (options.home ? 'HOME' : 'TERMS')
    const cn = document.locales['zh-CN']
    if (!cn) throw Error('Missing demo Chinese page')
    if (!target || !options.missingTW) document.locales['zh-TW'] = structuredClone(cn)
    for (const locale of order) {
      const data = document.locales[locale]
      if (!data) continue
      if (page.type === 'NOT_FOUND') data.root.props.noindex = false // suppress by type independently
      if (!target) continue
      if (options.hidden?.includes(locale)) data.root.props.noindex = true
      if (page.type === 'TERMS') {
        data.root.props.title = copy[locale]
        data.content = [
          { type: 'RichText', props: { id: 'buyer-text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: copy[locale] }] }] } } },
        ]
      }
    }
    return { ...page, route: page.type === 'TERMS' ? terms : page.route, document }
  })
  const sample = pages.find((p) => p.type === 'PRIVACY')
  if (!sample) throw Error('Missing product template seed')
  pages.push({ ...sample, id: '00000000-0000-4000-8000-00000000d594', type: 'PRODUCT', route: '/products/:slug', document: structuredClone(sample.document) })
  return { ...input, baseUrl: origin + '/', trustLevel: 'T2', servingState: 'NORMAL', site: { settings, pages } }
}
const build = (options?: Options) => renderer.compileStaticSiteRelease(fixture(options))

function page(artifact: CompiledReleaseArtifact, path: string) {
  const file = path.endsWith('/404.html') ? path.slice(1) : path === '/' ? 'index.html' : path.slice(1) + '/index.html'
  const html = artifact.files[file]?.content
  const head = html?.match(/<head>([\s\S]*?)<\/head>/)?.[1]
  const body = html?.match(/<body>([\s\S]*?)<\/body>/)?.[1]
  if (!head || !body) throw Error('Missing compiled document: ' + file)
  const alternates = [...head.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => Object.fromEntries([...tag.matchAll(/\s([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])))
    .filter((attrs) => attrs.rel === 'alternate' || attrs.hreflang !== undefined)
    .map(({ rel, hreflang, href }) => [rel, hreflang, href])
  return { head, body, alternates }
}
const alt = (locale: string, path: string) => ['alternate', locale, origin + path]
const english = alt('en', terms),
  simplified = alt('zh-CN', '/zh-CN' + terms),
  traditional = alt('zh-TW', '/zh-TW' + terms)
const fallback = alt('x-default', terms)
const all = [traditional, english, simplified, fallback]
const full = build()

it('control: all explicit translations link reciprocally in configuration order, with self and x-default last', () => {
  for (const prefix of ['/zh-TW', '', '/zh-CN']) {
    const path = prefix + terms
    const { head, alternates } = page(full, path)
    expect(alternates).toStrictEqual(all)
    expect(head).toContain(`<link rel="canonical" href="${origin}${path}">`)
    expect(head).toContain(`<meta property="og:url" content="${origin}${path}">`)
    expect(head).toContain('name="robots" content="index, follow"')
  }
})

it('excludes a hidden nondefault sibling, not other translations or the same locale on another page', () => {
  const mixed = build({ hidden: ['zh-TW'] })
  const hidden = page(mixed, '/zh-TW' + terms)
  expect(hidden.head).toContain('name="robots" content="noindex, nofollow"')
  expect(hidden.alternates).toStrictEqual([])
  expect(hidden.body).toContain(copy['zh-TW'])
  expect(page(mixed, '/zh-TW/contact')).toStrictEqual(page(full, '/zh-TW/contact'))
  for (const path of [terms, '/zh-CN' + terms]) {
    const before = page(full, path)
    const after = page(mixed, path)
    expect(after.body).toBe(before.body)
    expect(after.head).toBe(before.head.replace(`<link rel="alternate" hreflang="zh-TW" href="${origin}/zh-TW${terms}">\n`, ''))
    expect(after.alternates).toStrictEqual([english, simplified, fallback])
  }
})

it('omits both a hidden default and x-default, without redirecting it or removing surviving self links', () => {
  const mixed = build({ hidden: ['en'] })
  expect(page(mixed, terms).alternates).toStrictEqual([])
  for (const prefix of ['/zh-TW', '/zh-CN']) {
    const sibling = page(mixed, prefix + terms)
    expect(sibling.head).toContain('name="robots" content="index, follow"')
    expect(sibling.alternates).toStrictEqual([traditional, simplified])
  }
})

it('keeps an indexable default as both self and x-default even when it is the only indexable language', () => {
  const mixed = build({ primary: 'zh-CN', hidden: ['en', 'zh-TW'] })
  expect(page(mixed, terms).body).toContain(copy['zh-CN'])
  expect(page(mixed, terms).alternates).toStrictEqual([alt('zh-CN', terms), fallback])
})

it('control: a missing translation keeps its localized URL and inherits indexability from a visible default', () => {
  const missing = build({ missingTW: true })
  const target = page(missing, '/zh-TW' + terms)
  expect(target.body).toContain(copy.en)
  expect(target.head).toContain(`rel="canonical" href="${origin}/zh-TW${terms}"`)
  expect(target.alternates).toStrictEqual(all)
  expect(page(missing, terms).alternates).toStrictEqual(all)
})

it('a missing translation inherits noindex from the configured default; an explicit translation stays eligible', () => {
  const mixed = build({ primary: 'zh-CN', hidden: ['zh-CN'], missingTW: true })
  const missing = page(mixed, '/zh-TW' + terms)
  expect(missing.body).toContain(copy['zh-CN'])
  expect(missing.head).toContain('name="robots" content="noindex, nofollow"')
  expect(missing.alternates).toStrictEqual([])
  expect(page(mixed, terms).alternates).toStrictEqual([])
  const explicit = page(mixed, '/en' + terms)
  expect(explicit.body).toContain(copy.en)
  expect(explicit.alternates).toStrictEqual([alt('en', '/en' + terms)])
})

it('applies the same filter to home without inventing trailing slashes on locale roots', () => {
  const mixed = build({ home: true, hidden: ['zh-CN'] })
  for (const path of ['/', '/zh-TW']) expect(page(mixed, path).alternates).toStrictEqual([alt('zh-TW', '/zh-TW'), alt('en', '/'), alt('x-default', '/')])
  expect(page(mixed, '/zh-CN').alternates).toStrictEqual([])
})

it('control: no alternate tags on 404, :slug templates or an entirely hidden page', () => {
  const hidden = build({ hidden: order })
  for (const prefix of ['/zh-TW', '', '/zh-CN']) {
    expect(page(full, prefix + '/404.html').alternates).toStrictEqual([])
    expect(page(full, prefix + '/products/:slug').alternates).toStrictEqual([])
    expect(page(hidden, prefix + terms).alternates).toStrictEqual([])
  }
})

it.each([
  ['T0', 'NORMAL'],
  ['T2', 'SUBDOMAIN_ONLY_NOINDEX'],
  ['T2', 'FROZEN_ABUSE'],
  ['T2', 'OFFLINE'],
] as const)('control: suppresses the whole cluster under %s / %s', (trustLevel, servingState) => {
  const release = renderer.compileStaticSiteRelease({ ...fixture(), trustLevel, servingState })
  for (const prefix of ['/zh-TW', '', '/zh-CN']) {
    const target = page(release, prefix + terms)
    expect(target.head).toContain('name="robots" content="noindex, nofollow"')
    expect(target.alternates).toStrictEqual([])
  }
})

it('rebuilds every sibling head on an indexability change and a reversal, matching the complete full release', () => {
  const previous = fixture()
  const next = fixture({ hidden: ['zh-CN'] })
  const target = previous.site.settings.footer.legal.termsPageId
  const mixed = renderer.compileStaticSiteRelease(next)
  const forward = compileIncrementalSiteRelease(full, previous, next, renderer.fullBlockRegistry)
  expect(forward.mode).toBe('INCREMENTAL')
  expect(forward.recompiledPageIds).toContain(target)
  expect(forward.reusedPageIds).toContain(previous.site.settings.footer.legal.privacyPageId)
  expect(forward.artifact).toStrictEqual(mixed)
  const reversal = compileIncrementalSiteRelease(forward.artifact, next, previous, renderer.fullBlockRegistry)
  expect(reversal.mode).toBe('INCREMENTAL')
  expect(reversal.artifact).toStrictEqual(full)
  for (const path of [terms, '/zh-TW' + terms]) {
    expect(page(forward.artifact, path).alternates).toStrictEqual([traditional, english, fallback])
    expect(page(reversal.artifact, path).alternates).toStrictEqual(all)
  }
})
