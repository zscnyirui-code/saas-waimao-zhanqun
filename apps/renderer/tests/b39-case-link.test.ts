// The link of a case study is in the page's language. (The catalogue list's button keeps its English text on zh-CN:
// the locked test c1-catalog-reset-detail-qa-dot5 names it.)
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

describe('a case study link', () => {
  it('is Chinese on the Chinese page', () => {
    const demo = buildDemoCompileInput()
    const def = FULL_BLOCK_REGISTRY.get('CaseStudies')
    const block = {
      type: 'CaseStudies',
      props: {
        ...structuredClone(def?.defaults as object),
        id: 'cases',
        _v: 1,
        items: [{ title: 'Port', summary: 'Lights', results: [], link: { kind: 'url', href: 'https://example.test/' } }],
      },
    }
    const pages = demo.site.pages.map((page) => {
      if (page.route !== '/') return page
      const document = structuredClone(page.document) as { locales: Record<string, PageData> }
      for (const data of Object.values(document.locales)) data.content.push(structuredClone(block) as PageData['content'][number])
      return { ...page, document }
    })
    const settings = { ...demo.site.settings, locales: ['en', 'zh-CN'] }
    const { files } = compileStaticSiteRelease({ ...demo, site: { ...demo.site, settings, pages } } as typeof demo, FULL_BLOCK_REGISTRY)
    expect(files['zh-CN/index.html']?.content).toMatch(/class="case-link"[^>]*>查看详情<\/a>/)
    expect(files['index.html']?.content).toContain('>View details</a>')
  })
})
