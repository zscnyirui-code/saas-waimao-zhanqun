// Dot3 S2 · C7-10. Only the offline compiler's serialized locale indexes are under test.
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
type Content = PageData['content']
type Locale = 'en' | 'zh-CN'
const facts = new Map<string, FactRecord>()
function confirmed(suffix: number, text: string) {
  const id = 'c7100000-0000-4000-8000-00000000000' + String(suffix)
  facts.set(id, {
    id,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'attrmarker_' + suffix,
    value: { t: 'text', text },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })
  return factRef(id)
}
const slate = confirmed(1, 'Slate')
const steel = confirmed(2, 'Steel')
const grey = confirmed(3, '岩灰')
const metal = confirmed(4, '精钢')
function tables(locale: Locale, updated = false): Content {
  const en = locale === 'en'
  const comparison = {
    type: 'ComparisonTable',
    props: {
      id: 'comparemarker',
      _v: 2,
      title: en ? 'Compare' : '型号',
      columns: en ? ['Mini', 'Plus'] : ['基础款', '增强款'],
      highlightRecommended: false,
      showUnitRow: true,
      rows: [
        { feature: en ? 'Shell' : '外壳', values: en ? [slate, 'Ivory'] : [grey, '象牙白'] },
        { feature: en ? 'Lens' : '透镜', values: en ? ['Clear', updated ? 'Prism' : 'Frosted'] : ['透明', '磨砂'] },
      ],
    },
  }
  const data = {
    type: 'DataTable',
    props: {
      id: 'datamarker',
      _v: 1,
      title: en ? 'Kits' : '配件',
      headers: en ? ['Part', 'Finish'] : ['部件', '材质'],
      striped: true,
      rows: en
        ? [
            ['Ring', steel],
            ['Base', updated ? 'Soft   Blue' : 'Soft   Gray'],
          ]
        : [
            ['圆环', metal],
            ['底座', '铝合金'],
          ],
    },
  }
  return [
    {
      type: 'Section',
      props: {
        id: 'groupmarker',
        _v: 1,
        anchor: 'anchormarker',
        background: 'surface',
        width: 'container',
        padding: 'normal',
        children: [
          { type: 'Columns', props: { id: 'columnsmarker', _v: 1, ratio: '1:1', stackOrder: 'first', first: [comparison], second: [data], third: [] } },
        ],
      },
    },
  ]
}
function input(en: Content = tables('en'), zh: Content = tables('zh-CN'), noindex = false): CompileInput {
  const page = (title: string, content: Content): PageData => ({ root: { props: { title, noindex } }, content })
  const pages = base.site.pages.map((p) =>
    p.type !== 'TERMS'
      ? p
      : {
          ...p,
          document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: { en: page('Catalog', en), 'zh-CN': page('目录', zh) } },
        },
  )
  return { ...base, site: { ...base.site, pages }, confirmedFacts: facts }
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
  expect(JSON.stringify([doc.excerpt, doc.keywords])).not.toMatch(/marker|c7100000|feature|striped|highlightRecommended|showUnitRow|https?:/i)
  return doc
}
describe('C7: resolved customer-visible product comparison and data tables in search', () => {
  it.each([
    ['en', 'Compare Mini Plus Shell Slate Ivory Lens Clear Frosted Kits Part Finish Ring Steel Base Soft Gray', 'slate', 'steel'],
    ['zh-CN', '型号 基础款 增强款 外壳 岩灰 象牙白 透镜 透明 磨砂 配件 部件 材质 圆环 精钢 底座 铝合金', '岩灰', '精钢'],
  ] as const)('visits nested table headers, row labels and resolved cells in display order for %s', (locale, expected, first, second) => {
    const doc = read(renderer.compileStaticSiteRelease(input()), locale)
    expect(doc.excerpt).toBe(expected)
    expect(doc.keywords).toEqual(expect.arrayContaining([first, second]))
  })
  it('retains existing text only on unrelated lists and grids', () => {
    const other: Content = [
      {
        type: 'CategoryGrid',
        props: {
          id: 'gridmarker',
          _v: 1,
          columns: 2,
          items: [{ categoryId: 'c7100000-0000-4000-8000-000000000005', name: 'Lamps', summary: 'Categorymarker' }],
        },
      },
      {
        type: 'DownloadList',
        props: {
          id: 'listmarker',
          _v: 1,
          title: 'Manuals',
          items: [{ title: 'Assembly', fileType: 'PDF', fileSizeLabel: 'Sizemarker', link: { kind: 'url', href: 'https://manual.example.test/targetmarker' } }],
        },
      },
    ]
    const doc = read(renderer.compileStaticSiteRelease(input(other)), 'en')
    expect(doc.excerpt).toBe('Lamps Manuals Assembly')
    expect(doc.keywords).toStrictEqual(['catalog', 'lamps', 'manuals', 'assembly'])
  })
  it('omits explicitly excluded pages in both languages', () => {
    const artifact = renderer.compileStaticSiteRelease(input(undefined, undefined, true))
    for (const locale of ['en', 'zh-CN'] as const) expect(matches(artifact, locale)).toStrictEqual([])
  })
  it('keeps the 220 UTF-16 unit and 16 keyword limits across rows without cutting a supplementary letter', () => {
    const singleColumn = (header: string, a: string, b: string): Content => [
      { type: 'DataTable', props: { id: 'only', _v: 1, headers: [header], rows: [[a], [b]], striped: false } },
    ]
    const words = Array.from({ length: 40 }, (_, i) => 'word' + String(i).padStart(2, '0'))
    const a = '灯'.repeat(145)
    const b = '罩'.repeat(67)
    const prefix = '品名 ' + a + ' ' + b
    expect(prefix.length).toBe(216)
    const artifact = renderer.compileStaticSiteRelease(
      input(singleColumn('Parts', words.slice(0, 20).join(' '), words.slice(20).join(' ')), singleColumn('品名', a, b + '𠮷灯具样品')),
    )
    const en = read(artifact, 'en')
    expect(en.excerpt).toBe(('Parts ' + words.join(' ')).slice(0, 217) + '...')
    expect(en.keywords).toStrictEqual(['catalog', 'parts', ...words.slice(0, 14)])
    expect(read(artifact, 'zh-CN').excerpt).toBe(prefix + '...')
  })
  it('rebuilds a changed comparison value and data cell exactly as a full compile does', () => {
    const before = input()
    const first = renderer.compileStaticSiteRelease(before)
    const next = input(tables('en', true))
    const full = renderer.compileStaticSiteRelease(next)
    const result = compileIncrementalSiteRelease(first, before, next, renderer.fullBlockRegistry)
    expect(result.mode).toBe('INCREMENTAL')
    expect(result.recompiledPageIds).toEqual([pageId])
    for (const locale of ['en', 'zh-CN']) {
      const path = `search-index.${locale}.json`
      expect(result.artifact.files[path]).toEqual(full.files[path])
    }
    expect(read(result.artifact, 'en').excerpt).toBe('Compare Mini Plus Shell Slate Ivory Lens Clear Prism Kits Part Finish Ring Steel Base Soft Blue')
    expect(read(result.artifact, 'zh-CN')).toStrictEqual(read(first, 'zh-CN'))
  })
})
