// Batch 49: two sentences about a read file stay apart, and a link to the place where a finding is fixed names it.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SavedSources } from '@/app/onboarding/wizard-saved'
import { FixPlaceLink } from '@/components/publish-notices'

describe('b49 notices', () => {
  it('keeps the count of facts and the rows left out in separate paragraphs', () => {
    const source = { id: '1', kind: 'file', fileName: 'a.csv', url: null, fileSizeBytes: 1, parseJobId: null, attempt: 1, virusScanned: true }
    const read = { ...source, status: 'PARTIAL', readCode: 'ROWS_LEFT_OUT', rowsLeftOut: 3, factsProposed: 1 }
    for (const [locale, count, rows] of [
      ['en', 'waiting for your confirmation: 1</p>', '>3 rows were left out'],
      ['zh-CN', '条数： 1</p>', '>有 3 行未读取'],
    ] as const) {
      const html = renderToStaticMarkup(h(SavedSources, { locale, sources: [read as never], busy: false, failed: false }))
      expect(html).toContain(count)
      expect(html).toContain(rows)
    }
  })

  it.each([
    ['/content/company', 'Open Content &gt; Company', '打开“内容 &gt; 企业档案”'],
    ['/facts', 'Open Materials &amp; facts', '打开“资料与事实”'],
    ['/assets/photo/1', 'Open Assets', '打开“素材”'],
    ['/site/languages', 'Open Website &gt; Languages', '打开“网站 &gt; 语言”'],
    ['/editor?pageId=1&locale=en', 'Open the page editor', '打开页面编辑器'],
    ['/products/catalog', 'Open Products', '打开“产品”'],
    ['/marketing/content-hub', 'Open Marketing &gt; Content', '打开“营销 &gt; 内容”'],
  ])('names the place for %s', (href, en, zh) => {
    expect(renderToStaticMarkup(h(FixPlaceLink, { href, locale: 'en' }))).toContain(`>${en}</a>`)
    expect(renderToStaticMarkup(h(FixPlaceLink, { href, locale: 'zh-CN' }))).toContain(`>${zh}</a>`)
  })
})
