// C7-10 / C6-12 / B2-10: compare serialized locale indexes from real offline compiles.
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
const pageId = demo.site.pages.find((p) => p.type === 'TERMS')?.id
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]
function certificate(n: number, text: string, overrides: Partial<FactRecord> = {}): FactRecord {
  return {
    id: 'c7100524-0000-4000-8000-' + String(n).padStart(12, '0'),
    subjectType: 'CERTIFICATE',
    subjectId: null,
    attributeKey: 'attributeMarker',
    status: 'CONFIRMED',
    riskLevel: 'HIGH',
    validUntil: null,
    value: { t: 'text', text },
    ...overrides,
  }
}

const first = certificate(1, 'Zinc   Seal')
const second = certificate(2, 'unused', { value: { t: 'list', items: ['Beacon', 'Prism'] } })
const third = certificate(3, 'Amber')
const excluded = [
  certificate(4, 'DraftMarker', { status: 'DRAFT' }),
  certificate(5, 'OldMarker', { status: 'EXPIRED' }),
  certificate(6, 'OtherMarker', { subjectType: 'PRODUCT' }),
]
const entries = [third, second, ...excluded, first]

function input(facts: FactRecord[], pick?: FactRecord[], noindex = false): CompileInput {
  const source = pick ? { kind: 'selected', certificates: pick.map((fact) => factRef(fact.id)) } : { kind: 'all' }
  const page = (title: string): PageData => ({
    root: { props: { title: 'Catalog', noindex } },
    content: [{ type: 'CertificateWall', props: { id: 'wallMarker', _v: 1, title, source, showNumber: true } }],
  })
  const pages = demo.site.pages.map((p) =>
    p.type !== 'TERMS' ? p : { ...p, document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: { en: page('Awards'), 'zh-CN': page('证书') } } },
  )
  return { ...demo, trustLevel: 'T1', site: { ...demo.site, pages }, confirmedFacts: new Map(facts.map((f) => [f.id, f])) }
}

function documents(artifact: CompiledReleaseArtifact, locale: Locale) {
  const file = artifact.files[`search-index.${locale}.json`]
  if (!file) throw new Error('Missing search index: ' + locale)
  const docs = JSON.parse(file.content) as SearchIndexDocument[]
  expect(docs.length).toBeGreaterThan(0)
  return docs.filter((doc) => doc.id === `${locale}:${pageId}`)
}
function read(artifact: CompiledReleaseArtifact, locale: Locale) {
  const docs = documents(artifact, locale)
  expect(docs).toHaveLength(1)
  const doc = docs[0]
  if (!doc) throw new Error('Missing wall document')
  expect(JSON.stringify([doc.excerpt, doc.keywords])).not.toMatch(/marker|c7100524|\$fact|showNumber|CertificateWall/i)
  return doc
}
function compareBuilds(before: CompileInput, next: CompileInput, changed: boolean) {
  const full = renderer.compileStaticSiteRelease(next)
  const result = compileIncrementalSiteRelease(renderer.compileStaticSiteRelease(before), before, next, renderer.fullBlockRegistry)
  expect(result.mode).toBe('INCREMENTAL')
  expect(result.recompiledPageIds).toEqual(changed ? [pageId] : [])
  if (!changed) expect(result.reusedPageIds).toContain(pageId)
  for (const locale of locales) {
    const path = `search-index.${locale}.json`
    expect(result.artifact.files[path]).toEqual(full.files[path])
  }
  return full
}

describe('C7: buyer-visible certificate wall search text', () => {
  it.each([
    ['en', 'terms/index.html', 'Beacon, Prism', 'Awards'],
    ['zh-CN', 'zh-CN/terms/index.html', 'Beacon、Prism', '证书'],
  ] as const)('uses only the localized merchant selection in its display order (%s)', (locale, path, label, title) => {
    const artifact = renderer.compileStaticSiteRelease(input(entries, [second, first]))
    const html = artifact.files[path]?.content ?? ''
    expect(html.replace(/\s+/g, ' ')).toContain('<li>' + label + '</li><li>Zinc Seal</li>')
    expect(html).not.toContain('Amber')
    const doc = read(artifact, locale)
    expect(doc.excerpt).toBe(title + ' ' + label + ' Zinc Seal')
    expect(doc.keywords).toStrictEqual(['catalog', title.toLowerCase(), 'beacon', 'prism', 'zinc', 'seal'])
  })

  it('updates selected order without drawing from an unselected fact', () => {
    const full = compareBuilds(input(entries, [second, first]), input(entries, [first, second]), true)
    expect(read(full, 'en').excerpt).toBe('Awards Zinc Seal Beacon, Prism')
    expect(read(full, 'zh-CN').excerpt).toBe('证书 Zinc Seal Beacon、Prism')
  })

  it('orders all usable certificate values by fact ID, not by input order or label', () => {
    const full = renderer.compileStaticSiteRelease(input(entries))
    expect(read(full, 'en').excerpt).toBe('Awards Zinc Seal Beacon, Prism Amber')
    expect(read(full, 'zh-CN').excerpt).toBe('证书 Zinc Seal Beacon、Prism Amber')
  })

  it('reuses a page on input-only reordering without changing the serialized index', () => {
    compareBuilds(input(entries), input([...entries].reverse()), false)
  })

  it('removes a certificate on its expiry date from all-mode search in both builds', () => {
    const limited = certificate(7, 'Daybreak', { validUntil: '2026-12-02' })
    const before = input([first, limited])
    expect(read(renderer.compileStaticSiteRelease(before), 'en').excerpt).toContain('Daybreak')
    const full = compareBuilds(before, { ...before, today: '2026-12-02' }, true)
    for (const locale of locales) expect(read(full, locale).keywords).not.toContain('daybreak')
    expect(read(full, 'en').excerpt).toBe('Awards Zinc Seal')
    expect(read(full, 'zh-CN').excerpt).toBe('证书 Zinc Seal')
  })

  it('still rejects an explicitly selected certificate that is no longer usable', () => {
    const expired = certificate(8, 'Withdrawn', { validUntil: demo.today })
    expect(() => renderer.compileStaticSiteRelease(input([expired], [expired]))).toThrowError(expect.objectContaining({ code: 'fact_unconfirmed' }))
  })

  it('excludes the noindex page from both locale indexes', () => {
    const artifact = renderer.compileStaticSiteRelease(input(entries, [first], true))
    for (const locale of locales) expect(documents(artifact, locale)).toEqual([])
  })

  it('preserves the keyword limit and does not split a surrogate pair when clipping', () => {
    const words = Array.from({ length: 20 }, (_, n) => 'word' + n)
    const start = 'Awards ' + words.join(' ') + ' '
    const prefix = start + 'Z'.repeat(216 - start.length)
    const long = certificate(9, prefix.slice('Awards '.length) + '𠮷 Blue Sky')
    const doc = read(renderer.compileStaticSiteRelease(input([long], [long])), 'en')
    expect(doc.excerpt).toBe(prefix + '...')
    expect(doc.keywords).toStrictEqual(['catalog', 'awards', ...words.slice(0, 14)])
  })
})
