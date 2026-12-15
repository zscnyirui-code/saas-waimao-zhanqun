// C7-10: public OEM step text in the existing serialized locale index. Offline synthetic data only.
import { type FactRecord, factRef } from '@platform/core'
import { type PageData, SITESPEC_SCHEMA_VERSION } from '@platform/sitespec'
import { expect, it } from 'vitest'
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
const factId = 'c7100000-0000-4000-8000-000000000021'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]

function page(locale: Locale, noindex: boolean): PageData {
  const en = locale === 'en'
  return {
    root: { props: { title: en ? 'OEM guide' : '定制指南', noindex } },
    content: [
      {
        type: 'OemProcess',
        props: {
          id: 'steps-marker',
          _v: 2,
          title: en ? 'Onboarding' : '定制流程',
          layoutStyle: 'vertical',
          showLeadTime: false,
          steps: [
            { stepNumber: 1, title: en ? 'Diffuser' : '扩散板', description: en ? factRef(factId) : '磨砂面板', leadTime: 'HiddenMarker' },
            { stepNumber: 2, title: en ? 'Masking' : '遮罩', description: en ? 'Edge tracing' : '边缘描线' },
          ],
        },
      },
    ],
  }
}

function input(surface = 'Frosted acrylic', noindex = false): CompileInput {
  const fact: FactRecord = {
    id: factId,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'surfaceMarker',
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
    value: { t: 'text', text: surface },
  }
  const document = { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: { en: page('en', noindex), 'zh-CN': page('zh-CN', noindex) } }
  const pages = demo.site.pages.map((p) => (p.type === 'TERMS' ? { ...p, document } : p))
  return { ...demo, site: { ...demo.site, pages }, confirmedFacts: new Map([[factId, fact]]) }
}

function entries(site: CompiledReleaseArtifact, locale: Locale) {
  const file = site.files['search-index.' + locale + '.json']
  if (!file) throw new Error('Missing index: ' + locale)
  expect(file.contentType).toContain('application/json')
  const docs = JSON.parse(file.content) as SearchIndexDocument[]
  expect(docs.length).toBeGreaterThan(0)
  return docs.filter((doc) => doc.id === locale + ':' + pageId)
}

it('renders both ordered steps without the configured hidden lead time', () => {
  const site = renderer.compileStaticSiteRelease(input())
  for (const [path, labels] of [
    ['terms/index.html', ['Diffuser', 'Frosted acrylic', 'Masking', 'Edge tracing']],
    ['zh-CN/terms/index.html', ['扩散板', '磨砂面板', '遮罩', '边缘描线']],
  ] as const) {
    const html = site.files[path]?.content ?? ''
    let at = -1
    for (const label of labels) {
      const next = html.indexOf(label, at + 1)
      expect(next).toBeGreaterThan(at)
      at = next
    }
    expect(html).not.toContain('HiddenMarker')
  }
  for (const locale of locales) expect(JSON.stringify(entries(site, locale))).not.toContain('HiddenMarker')
})

it.each([
  [
    'en',
    'Onboarding Diffuser Frosted acrylic Masking Edge tracing',
    ['oem', 'guide', 'onboarding', 'diffuser', 'frosted', 'acrylic', 'masking', 'edge', 'tracing'],
  ],
  ['zh-CN', '定制流程 扩散板 磨砂面板 遮罩 边缘描线', ['定制指南', '定制流程', '扩散板', '磨砂面板', '遮罩', '边缘描线']],
] as const)('indexes only visible titles and descriptions once and in order for %s', (locale, excerpt, keywords) => {
  const site = renderer.compileStaticSiteRelease(input())
  const matches = entries(site, locale)
  expect(matches).toHaveLength(1)
  expect(matches[0]).toMatchObject({ locale, excerpt, keywords })
})

it('does not index a noindex page in either locale', () => {
  const site = renderer.compileStaticSiteRelease(input('Frosted acrylic', true))
  for (const locale of locales) expect(entries(site, locale)).toStrictEqual([])
})

it('updates a referenced description without touching unrelated files and agrees with a full build', () => {
  const before = input()
  const after = input('Clear acrylic')
  const old = renderer.compileStaticSiteRelease(before)
  const fresh = renderer.compileStaticSiteRelease(after)
  const next = compileIncrementalSiteRelease(old, before, after, renderer.fullBlockRegistry)
  expect(next.mode).toBe('INCREMENTAL')
  expect(next.recompiledPageIds).toStrictEqual([pageId])
  expect(next.artifact.files).toStrictEqual(fresh.files)
  expect(Object.keys(fresh.files).sort()).toStrictEqual(Object.keys(old.files).sort())
  for (const [path, file] of Object.entries(old.files)) {
    if (path === 'search-index.en.json') continue
    const content = path === 'terms/index.html' ? file.content.replace('Frosted acrylic', 'Clear acrylic') : file.content
    expect(fresh.files[path], path).toStrictEqual({ ...file, content })
  }
  const doc = entries(next.artifact, 'en')[0]
  expect(doc?.excerpt).toBe('Onboarding Diffuser Clear acrylic Masking Edge tracing')
  expect(doc?.keywords).toContain('clear')
  expect(doc?.keywords).not.toContain('frosted')
})
