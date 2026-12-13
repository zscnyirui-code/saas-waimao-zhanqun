// C7-10: synthetic snapshots through the existing strict registry and offline compiler only.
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
const demo = buildDemoCompileInput()
const pageId = demo.site.pages.find((page) => page.type === 'TERMS')?.id
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
type Content = PageData['content']
type Label = string | ReturnType<typeof factRef>
const powerId = 'c7100922-0000-4000-8000-000000000001'
const tonesId = 'c7100922-0000-4000-8000-000000000002'

function fact(id: string, value: FactRecord['value']): FactRecord {
  return { id, subjectType: 'PRODUCT', subjectId: null, attributeKey: 'attributeMarker', status: 'CONFIRMED', riskLevel: 'LOW', validUntil: null, value }
}

function selector(id: string, attributeLabel: string, labels: Label[], title?: string, showInquiryAction = true) {
  const options = labels.map((label, i) => ({ code: 'codeMarker' + i, skuRef: 'skuMarker' + i, label }))
  return { type: 'VariantSelector', props: { id: id + 'Marker', _v: 1, ...(title ? { title } : {}), attributeLabel, options, showInquiryAction } }
}
function existing(): Content {
  return [
    { type: 'DataTable', props: { id: 'tableMarker', _v: 1, headers: ['Shell'], rows: [['Alloy']], striped: true } },
    {
      type: 'DownloadList',
      props: {
        id: 'downloadMarker',
        _v: 1,
        title: 'Files',
        items: [
          {
            title: 'Guide',
            fileType: 'PDF',
            fileSizeLabel: 'sizeMarker',
            link: { kind: 'url', href: 'https://sample.invalid/linkMarker' },
          },
        ],
      },
    },
  ]
}

function nested(locale: Locale): Content {
  const en = locale === 'en'
  const first = en
    ? selector('finish', 'Finish', ['Frost   White', factRef(tonesId)], 'Choices')
    : selector('finish', '面层', ['磨砂白', factRef(tonesId)], '可选款式')
  const second = en
    ? selector('power', 'Power', [factRef(powerId), 'Wide & Bright'], undefined, false)
    : selector('power', '光型', ['宽角', '聚光'], undefined, false)
  return [
    {
      type: 'Section',
      props: {
        id: 'sectionMarker',
        _v: 1,
        background: 'surface',
        width: 'container',
        padding: 'normal',
        anchor: 'anchor-marker',
        children: [{ type: 'Columns', props: { id: 'columnsMarker', _v: 1, ratio: '1:1', stackOrder: 'first', first: [first], second: [second], third: [] } }],
      },
    },
    ...(en ? existing() : []),
  ]
}

function input(watts = 28, noindex = false, en = nested('en'), zh = nested('zh-CN')): CompileInput {
  const page = (title: string, content: Content): PageData => ({ root: { props: { title, noindex } }, content })
  const pages = demo.site.pages.map((p) =>
    p.type !== 'TERMS'
      ? p
      : {
          ...p,
          document: {
            schemaVersion: SITESPEC_SCHEMA_VERSION,
            locales: {
              en: page('Catalog', en),
              'zh-CN': page('目录', zh),
            },
          },
        },
  )
  const facts = [
    fact(tonesId, { t: 'list', items: ['Alpine', 'Pearl'] }),
    fact(powerId, { t: 'number', n: watts, unit: 'W' }),
    fact('c7100922-0000-4000-8000-000000000003', { t: 'text', text: 'unusedMarker' }),
  ]
  return { ...demo, site: { ...demo.site, pages }, confirmedFacts: new Map(facts.map((f) => [f.id, f])) }
}

function documents(result: CompiledReleaseArtifact, locale: Locale) {
  const file = result.files['search-index.' + locale + '.json']
  if (!file) throw new Error('Missing index: ' + locale)
  expect(file.contentType).toContain('application/json')
  const docs = JSON.parse(file.content) as SearchIndexDocument[]
  expect(docs.length).toBeGreaterThan(0)
  return docs.filter((doc) => doc.id === locale + ':' + pageId)
}
function read(result: CompiledReleaseArtifact, locale: Locale) {
  const matches = documents(result, locale)
  expect(matches).toHaveLength(1)
  const doc = matches[0]
  if (!doc) throw new Error('Missing fixture page')
  expect(doc.locale).toBe(locale)
  expect(JSON.stringify([doc.excerpt, doc.keywords])).not.toMatch(/marker|c7100922|\$fact|skuRef|VariantSelector|showInquiryAction|striped|https?:/i)
  return doc
}

describe('C7: buyer-visible variant labels in serialized locale indexes', () => {
  it('uses existing localized legends and option text without changing their rendered content', () => {
    const site = renderer.compileStaticSiteRelease(input())
    for (const [path, labels] of [
      ['terms/index.html', ['Finish', 'Frost   White', 'Alpine, Pearl', 'Power', '28 W', 'Wide &amp; Bright']],
      ['zh-CN/terms/index.html', ['面层', '磨砂白', 'Alpine、Pearl', '光型', '宽角', '聚光']],
    ] as const) {
      const html = site.files[path]?.content ?? ''
      const shown = Array.from(html.matchAll(/<(legend|span)>([^<>]*)<\/\1>/g), (match) => match[2]).filter((value) => labels.some((label) => label === value))
      expect(shown).toStrictEqual(labels)
    }
  })

  it('retains table cells and download titles, not file metadata or destinations', () => {
    const site = renderer.compileStaticSiteRelease(input(28, false, existing()))
    const doc = read(site, 'en')
    expect(doc.excerpt).toBe('Shell Alloy Files Guide')
    expect(doc.keywords).toStrictEqual(['catalog', 'shell', 'alloy', 'files', 'guide'])
  })

  it('omits a noindex page even with visible choices in both languages', () => {
    const site = renderer.compileStaticSiteRelease(input(28, true))
    for (const locale of locales) expect(documents(site, locale)).toStrictEqual([])
  })

  it.each([
    [
      'en',
      'Choices Finish Frost White Alpine, Pearl Power 28 W Wide & Bright Shell Alloy Files Guide',
      ['catalog', 'choices', 'finish', 'frost', 'white', 'alpine', 'pearl', 'power', '28', 'wide', 'bright', 'shell', 'alloy', 'files', 'guide'],
    ],
    ['zh-CN', '可选款式 面层 磨砂白 Alpine、Pearl 光型 宽角 聚光', ['目录', '可选款式', '面层', '磨砂白', 'alpine', 'pearl', '光型', '宽角', '聚光']],
  ] as const)('indexes nested labels once in public order and resolves facts in %s', (locale, excerpt, keywords) => {
    const doc = read(renderer.compileStaticSiteRelease(input()), locale)
    expect([doc.excerpt, doc.keywords]).toStrictEqual([excerpt, keywords])
  })

  it('includes the visible legend even with no options, but not configuration or an invented title', () => {
    const site = renderer.compileStaticSiteRelease(input(28, false, [selector('empty', 'Lamp size', [], undefined, false)]))
    const doc = read(site, 'en')
    expect(doc.excerpt).toBe('Lamp size')
    expect(doc.keywords).toStrictEqual(['catalog', 'lamp', 'size'])
  })

  it('applies the established UTF-16 and 16-keyword budgets after adding option labels', () => {
    const words = Array.from({ length: 20 }, (_, i) => 'optionword' + String(i).padStart(2, '0'))
    const labels = ['灯'.repeat(55), '壳'.repeat(55), '罩'.repeat(55), '珠'.repeat(45)]
    const prefix = '颜色 ' + labels.join(' ')
    expect(prefix.length).toBe(216)
    const site = renderer.compileStaticSiteRelease(
      input(28, false, [selector('wide', 'Finish', words)], [selector('wide', '颜色', [...labels.slice(0, 3), labels[3] + '𠮷灯具样品'])]),
    )
    const en = read(site, 'en')
    const zh = read(site, 'zh-CN')
    expect(zh.excerpt).not.toMatch(/\p{Surrogate}/u)
    expect([en.excerpt, en.keywords, zh.excerpt]).toStrictEqual([
      ('Finish ' + words.join(' ')).slice(0, 217) + '...',
      ['catalog', 'finish', ...words.slice(0, 14)],
      prefix + '...',
    ])
  })

  it('changes only the referenced power text outside the index; incremental and fresh builds agree byte for byte', () => {
    const before = input(28)
    const after = input(42)
    const initial = renderer.compileStaticSiteRelease(before)
    const full = renderer.compileStaticSiteRelease(after)
    const next = compileIncrementalSiteRelease(initial, before, after, renderer.fullBlockRegistry)
    expect(next.mode).toBe('INCREMENTAL')
    expect(next.recompiledPageIds).toStrictEqual([pageId])
    expect(next.artifact.files).toStrictEqual(full.files)
    expect(Object.keys(full.files).sort()).toStrictEqual(Object.keys(initial.files).sort())
    for (const [name, file] of Object.entries(initial.files)) {
      if (name === 'search-index.en.json') continue
      const content = name === 'terms/index.html' ? file.content.replace('>28 W<', '>42 W<') : file.content
      if (name === 'terms/index.html') expect(content !== file.content).toBe(true)
      expect(full.files[name], name).toStrictEqual({ ...file, content })
    }
    const old = read(initial, 'en')
    const fresh = read(next.artifact, 'en')
    expect(old.excerpt).toContain('Power 28 W')
    expect(fresh.excerpt).toBe(old.excerpt.replace('Power 28 W', 'Power 42 W'))
    expect(fresh.keywords).toContain('42')
    expect(fresh.keywords).not.toContain('28')
  })
})
