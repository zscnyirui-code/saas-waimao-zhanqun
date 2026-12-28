// A search a visitor can see always leads somewhere: without a /search page of the merchant's own the site gets one,
// with results from the published index, every published product below as the way on, in the page's language.
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), id, _v: 1, ...extra },
})
const popup = block('OverlayPanel', 'pop', { _variant: 'search' })
const inline = block('UtilityMessage', 'find', { kind: 'search-results', title: 'Find' })

const compile = (blocks: unknown[], own: { route: string; data: unknown }[] = []) => {
  const demo = buildDemoCompileInput()
  const pages = demo.site.pages.map((page) => {
    if (page.route !== '/') return page
    const document = structuredClone(page.document) as { locales: Record<string, PageData> }
    for (const data of Object.values(document.locales)) data.content.push(...(structuredClone(blocks) as PageData['content']))
    return { ...page, document }
  })
  const extra = own.map((p) => ({
    id: '00000000-0000-4000-8000-000000000095',
    route: p.route,
    type: 'CUSTOM' as const,
    document: { schemaVersion: 1, locales: { en: p.data } },
  }))
  return compileStaticSiteRelease(
    {
      ...demo,
      trustLevel: 'T1',
      site: { ...demo.site, settings: { ...demo.site.settings, locales: ['en', 'zh-CN'] }, pages: [...pages, ...extra] },
    } as typeof demo,
    FULL_BLOCK_REGISTRY,
  ).files
}
const main = (html: string | undefined) => /<main[^>]*>([\s\S]*)<\/main>/.exec(html ?? '')?.[1] ?? ''

describe('a site with a search and no /search page of the merchant', () => {
  it.each([
    ['popup', [popup]],
    ['block', [inline]],
  ])('%s: has the page its form sends to, in both languages, outside the sitemap', (_name, blocks) => {
    const files = compile(blocks)
    for (const [prefix, title] of [
      ['', 'Search'],
      ['zh-CN/', '搜索'],
    ] as const) {
      const html = files[`${prefix}search/index.html`]?.content ?? ''
      expect(main(html)).toContain(`<h1>${title}</h1>`)
      expect(main(html)).toContain(`data-search-index="/search-index.${prefix ? 'zh-CN' : 'en'}.json"`)
      expect(main(html)).toMatch(new RegExp(`href="/${prefix}contact"`))
      expect(html).toContain('noindex')
    }
    expect(files['sitemap.xml']?.content).not.toContain('/search<')
    expect(files['search-index.en.json']?.content).not.toContain('"route":"/search"')
  })

  it('names the popup’s field and button in the page’s language', () => {
    const home = main(compile([popup])['zh-CN/index.html']?.content)
    expect(home).toContain('>搜索</label>')
    expect(home).toContain('>搜索</button>')
    expect(home).toContain('>打开</button>')
  })
})

describe('where nothing changes', () => {
  it('adds no page to a site without a search', () => {
    expect(compile([])['search/index.html']).toBeUndefined()
  })

  it('leaves the merchant’s own /search page as theirs', () => {
    const data = { root: { props: { title: 'Our finder' } }, content: [block('UtilityMessage', 'mine', { kind: 'search-results', title: 'Our finder' })] }
    const html = main(compile([popup], [{ route: '/search', data }])['search/index.html']?.content)
    expect(html).toContain('<h1>Our finder</h1>')
  })
})
