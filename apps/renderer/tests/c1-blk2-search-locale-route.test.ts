// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// A form's destination is compared with a different page actually emitted by the
// offline release compiler. Neither the form nor the synthetic host is contacted.
import { type PageData, pageDocumentSchema, type SitePageInput } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

type Locale = 'en' | 'zh-CN'

function utility(id: string, title: string): PageData['content'][number] {
  return { type: 'UtilityMessage', props: { id, _v: 1, kind: 'search-results', title, actions: [] } }
}

function build(defaultLocale: Locale, chineseSearchCopy: boolean) {
  const input = buildDemoCompileInput()
  const homePages = input.site.pages.map(page => {
    if (page.type !== 'HOME') return page
    const doc = pageDocumentSchema.parse(page.document)
    for (const loc of ['en', 'zh-CN'] as const) {
      const body = doc.locales[loc]
      if (!body) throw new Error('demo fixture is missing homepage ' + loc)
      body.content.unshift(utility('find-on-home', loc === 'en' ? 'Find in catalogue' : '查找产品'))
    }
    return { ...page, document: doc }
  })
  const destBody = (title: string): PageData => ({
    root: { props: { title } }, content: [utility('results-page', title)],
  })
  const searchPage: SitePageInput = {
    id: '00000000-0000-4000-8000-000000000951', type: 'CUSTOM', route: '/search',
    document: { schemaVersion: 1, locales: {
      en: destBody('Catalogue search fixture'),
      ...(chineseSearchCopy ? { 'zh-CN': destBody('目录搜索示例') } : {}),
    } },
  }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...input, site: { settings: { ...input.site.settings, defaultLocale }, pages: [...homePages, searchPage] },
  })
}

function compiledDocument(artifact: ReturnType<typeof build>, path: string): Document {
  const html = artifact.files[path]?.content
  if (!html) throw new Error('expected an emitted HTML artifact at ' + path)
  return new DOMParser().parseFromString(html, 'text/html')
}

function verifyForm(artifact: ReturnType<typeof build>, sourcePath: string, targetPath: string,
  locale: Locale, canonicalPath: string, expectedTitle: string) {
  const source = compiledDocument(artifact, sourcePath)
  const destination = compiledDocument(artifact, targetPath)
  expect(source.documentElement.lang).toBe(locale)
  expect(destination.documentElement.lang).toBe(locale)
  expect(destination.body.textContent).toContain(expectedTitle)
  const target = destination.querySelector('link[rel="canonical"]')?.getAttribute('href')
  if (!target) throw new Error('search destination has no canonical URL')
  expect(new URL(target).pathname).toBe(canonicalPath)
  const form = source.querySelector<HTMLFormElement>('#find-on-home form[role="search"]')
  if (!form) throw new Error('homepage has no buyer search form')
  expect(form.method.toLowerCase()).toBe('get')
  const query = form.querySelector<HTMLInputElement>('input[type="search"][name="q"]')
  if (!query) throw new Error('search query is not a successful GET field')
  query.value = 'sample lamp'
  expect(new FormData(form).get('q')).toBe(query.value)
  expect(form.getAttribute('action')).toBe(new URL(target).pathname)
}

describe('C1-BLK2: buyer search navigates to the published page for the current locale', () => {
  it('English default keeps GET /search and the q field', () => {
    verifyForm(build('en', true), 'index.html', 'search/index.html', 'en', '/search', 'Catalogue search fixture')
  })

  it('Chinese uses the published Chinese search page, not the default-language page', () => {
    verifyForm(build('en', true), 'zh-CN/index.html', 'zh-CN/search/index.html', 'zh-CN', '/zh-CN/search', '目录搜索示例')
  })

  it('the Chinese route is still published when only the search page copy falls back to English', () => {
    verifyForm(build('en', false), 'zh-CN/index.html', 'zh-CN/search/index.html', 'zh-CN', '/zh-CN/search', 'Catalogue search fixture')
  })

  it('when Chinese is the site default, it stays unprefixed and English goes to its own page', () => {
    const artifact = build('zh-CN', true)
    verifyForm(artifact, 'index.html', 'search/index.html', 'zh-CN', '/search', '目录搜索示例')
    verifyForm(artifact, 'en/index.html', 'en/search/index.html', 'en', '/en/search', 'Catalogue search fixture')
  })
})
