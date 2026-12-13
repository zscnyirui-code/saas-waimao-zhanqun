// Dot3 S2 · C7-10. Check only serialized locale indexes from the offline compiler.
// The price and outcome fixtures satisfy the real block schemas; neither is extra search copy.
import { type FactRecord, factRef } from '@platform/core'
import { type PageData, SITESPEC_SCHEMA_VERSION } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type SearchIndexDocument,
} from '../src/index.ts'

const renderer = createStaticSiteRenderer()
const base = buildDemoCompileInput()
const pageId = base.site.pages.find((p) => p.type === 'TERMS')?.id
const priceId = 'c7100000-0000-4000-8000-000000000001'
const resultId = 'c7100000-0000-4000-8000-000000000002'
const link = { kind: 'url', href: 'https://sample.example.test/detailmarker' }
const action = { label: 'Actionmarker', link }
const fact = (id: string, text: string): FactRecord => ({
  id,
  subjectType: 'PRODUCT',
  subjectId: null,
  attributeKey: 'sample_' + id.slice(-4),
  value: { t: 'text', text },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: null,
})
type Content = PageData['content']
type Locale = 'en' | 'zh-CN'
function publicBlocks(locale: Locale, name?: string, summary?: string): Content {
  const en = locale === 'en'
  return [
    {
      type: 'Pricing',
      props: {
        id: 'plans',
        _v: 1,
        title: en ? 'Plans' : '方案',
        note: 'Notemarker',
        plan: {
          kind: 'tiers',
          tiers: [
            { name: name ?? (en ? 'Starter   Kit' : '入门套装'), features: ['Featuremarker'], price: factRef(priceId), action },
            { name: en ? 'Professional' : '专业版', features: [] },
          ],
        },
      },
    },
    {
      type: 'CaseStudies',
      props: {
        id: 'cases',
        _v: 1,
        title: en ? 'Projects' : '案例',
        items: [
          {
            title: en ? 'Dock' : '码头',
            summary: summary ?? (en ? 'Safer   unloading' : '改善装卸照明'),
            customer: 'Customermarker',
            link,
            results: [{ label: 'Metricmarker', value: factRef(resultId) }],
          },
          { title: en ? 'Office' : '办公室', summary: en ? 'Quieter workspace' : '降低噪声', results: [] },
        ],
      },
    },
  ]
}
function input(en: Content = publicBlocks('en'), zh: Content = publicBlocks('zh-CN'), noindex = false): CompileInput {
  const page = (title: string, content: Content): PageData => ({ root: { props: { title, noindex } }, content })
  const pages = base.site.pages.map((p) =>
    p.type !== 'TERMS'
      ? p
      : {
          ...p,
          document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: { en: page('Offers', en), 'zh-CN': page('合作', zh) } },
        },
  )
  return {
    ...base,
    site: { ...base.site, pages },
    confirmedFacts: new Map([
      [priceId, fact(priceId, 'USD 12.45 per kit')],
      [resultId, fact(resultId, 'Resultmarker 42 percent')],
    ]),
  }
}
function matches(artifact: CompiledReleaseArtifact, locale: Locale) {
  const file = artifact.files[`search-index.${locale}.json`]
  if (!file) throw new Error('Missing search index: ' + locale)
  expect(file.contentType).toContain('application/json')
  const docs = JSON.parse(file.content) as SearchIndexDocument[]
  expect(docs.length).toBeGreaterThan(0)
  return docs.filter((doc) => doc.id === `${locale}:${pageId}`)
}
function read(artifact: CompiledReleaseArtifact, locale: Locale) {
  const docs = matches(artifact, locale)
  expect(docs).toHaveLength(1)
  const doc = docs[0]
  if (!doc) throw new Error('Missing fixture page')
  expect(doc.locale).toBe(locale)
  expect(JSON.stringify(doc)).not.toMatch(/marker|USD|12\.45|42 percent/i)
  return doc
}

describe('C7: ordered public plan and case text in the static search index', () => {
  it.each([
    ['en', 'Plans Starter Kit Professional Projects Dock Safer unloading Office Quieter workspace', 'starter', 'unloading'],
    ['zh-CN', '方案 入门套装 专业版 案例 码头 改善装卸照明 办公室 降低噪声', '专业版', '改善装卸照明'],
  ] as const)('includes each tier name and each case summary directly after its own title in %s', (locale, expected, tier, term) => {
    const doc = read(renderer.compileStaticSiteRelease(input()), locale)
    expect(doc.excerpt).toBe(expected)
    expect(doc.keywords).toEqual(expect.arrayContaining([tier, term]))
  })

  it('leaves unrelated item summaries and other structured pricing fields out of the excerpt and keywords', () => {
    const other: Content = [
      {
        type: 'CategoryGrid',
        props: { id: 'grid', _v: 1, columns: 2, items: [{ categoryId: 'c7100000-0000-4000-8000-000000000003', name: 'Tools', summary: 'Categorymarker' }] },
      },
      {
        type: 'Pricing',
        props: { id: 'ladder', _v: 1, title: 'Volume', plan: { kind: 'ladder', rows: [{ quantityLabel: 'Quantitymarker', price: factRef(priceId) }] } },
      },
      {
        type: 'Pricing',
        props: { id: 'kit', _v: 1, title: 'Trial', plan: { kind: 'sample', description: 'Descriptionmarker', price: factRef(priceId), action } },
      },
    ]
    const doc = read(renderer.compileStaticSiteRelease(input(other)), 'en')
    expect(doc.excerpt).toBe('Tools Volume Trial')
    expect(doc.keywords).toStrictEqual(['offers', 'tools', 'volume', 'trial'])
  })

  it('does not index either locale of an explicitly excluded page', () => {
    const artifact = renderer.compileStaticSiteRelease(input(undefined, undefined, true))
    expect(matches(artifact, 'en')).toStrictEqual([])
    expect(matches(artifact, 'zh-CN')).toStrictEqual([])
  })

  it('uses the existing 220-unit excerpt and 16-term keyword budgets, including complete Unicode boundaries', () => {
    const oneCase = (summary: string): Content => [
      {
        type: 'CaseStudies',
        props: {
          id: 'only',
          _v: 1,
          items: [{ title: 'Case', summary, results: [] }],
        },
      },
    ]
    const english = Array.from({ length: 40 }, (_, i) => 'word' + String(i).padStart(2, '0')).join(' ')
    const prefix = '灯'.repeat(211)
    const artifact = renderer.compileStaticSiteRelease(input(oneCase(english), oneCase(prefix + '𠮷' + '灯具样品')))
    const en = read(artifact, 'en')
    expect(en.excerpt).toBe(('Case ' + english).slice(0, 217) + '...')
    expect(en.keywords).toStrictEqual(['offers', 'case', ...english.split(' ').slice(0, 14)])
    expect(read(artifact, 'zh-CN').excerpt).toBe('Case ' + prefix + '...')
  })

  it('rebuilds changed tier names and summaries in one page; incremental locale indexes equal a fresh build', () => {
    const before = input()
    const first = renderer.compileStaticSiteRelease(before)
    const next = input(publicBlocks('en', 'Beacon', 'Simpler loading'))
    const full = renderer.compileStaticSiteRelease(next)
    const result = compileIncrementalSiteRelease(first, before, next, renderer.fullBlockRegistry)
    expect(result.mode).toBe('INCREMENTAL')
    expect(result.recompiledPageIds).toEqual([pageId])
    for (const locale of ['en', 'zh-CN']) {
      const path = `search-index.${locale}.json`
      expect(result.artifact.files[path]).toEqual(full.files[path])
    }
    expect(read(result.artifact, 'en').excerpt).toBe('Plans Beacon Professional Projects Dock Simpler loading Office Quieter workspace')
    expect(read(result.artifact, 'zh-CN')).toStrictEqual(read(first, 'zh-CN'))
  })
})
