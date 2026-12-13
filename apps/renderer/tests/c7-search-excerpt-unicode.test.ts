// Dot3 S2 · C7-10. Inspect the serialized locale indexes from real full and changed-page builds.
// The existing budget is UTF-16 units, not code points, bytes or graphemes.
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
const prefix = '灯'.repeat(216)
const split = prefix + '𠮷' + '灯具示例'
const english = 'Standard terms apply.'
const locales = ['en', 'zh-CN'] as const
type Locale = (typeof locales)[number]

function pageText(title: string, text: string, noindex: boolean): PageData {
  return {
    root: { props: { title, noindex } },
    content: [{ type: 'RichText', props: { id: 'sample-copy', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }],
  }
}
function input(zh: string, en = english, noindex = false): CompileInput {
  const base = buildDemoCompileInput()
  const pages = base.site.pages.map((page) => {
    if (page.type !== 'TERMS') return page
    const content = { en: pageText('Terms', en, noindex), 'zh-CN': pageText('服务条款', zh, noindex) }
    return { ...page, document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: content } }
  })
  return { ...base, site: { ...base.site, pages } }
}
const termsId = buildDemoCompileInput().site.pages.find((page) => page.type === 'TERMS')?.id
function documents(artifact: CompiledReleaseArtifact, locale: Locale) {
  const file = artifact.files[`search-index.${locale}.json`]
  if (!file) throw new Error('Missing locale index: ' + locale)
  expect(file.contentType).toContain('application/json')
  return JSON.parse(file.content) as SearchIndexDocument[]
}
function excerpt(artifact: CompiledReleaseArtifact, locale: Locale) {
  const matches = documents(artifact, locale).filter((doc) => doc.id === `${locale}:${termsId}`)
  expect(matches).toHaveLength(1)
  const doc = matches[0]
  if (!doc) throw new Error('Missing terms document')
  expect(doc.locale).toBe(locale)
  expect(doc.excerpt.length).toBeLessThanOrEqual(220)
  // JSON can represent an isolated surrogate with an escape. Check the actual parsed text.
  expect(doc.excerpt).not.toMatch(/\p{Surrogate}/u)
  return doc.excerpt
}

describe('C7: offline search excerpt boundaries', () => {
  it('backs up one unit only if cutting at 217 would split a supplementary ideograph', () => {
    const artifact = renderer.compileStaticSiteRelease(input(split))
    expect(excerpt(artifact, 'en')).toBe(english)
    expect(excerpt(artifact, 'zh-CN')).toBe(prefix + '...')
  })

  it('honors the same boundary in the other locale after earlier supplementary characters', () => {
    const before = '💡'.repeat(108)
    const artifact = renderer.compileStaticSiteRelease(input('双语条款', before + '💡' + 'terms'))
    expect(excerpt(artifact, 'zh-CN')).toBe('双语条款')
    expect(excerpt(artifact, 'en')).toBe(before + '...')
  })

  it('retains a complete pair ending at unit 217 and keeps ordinary ASCII truncation unchanged', () => {
    const complete = '灯'.repeat(215) + '𠮷'
    const artifact = renderer.compileStaticSiteRelease(input(complete + '灯具样品', 'A'.repeat(221)))
    expect(excerpt(artifact, 'zh-CN')).toBe(complete + '...')
    expect(excerpt(artifact, 'en')).toBe('A'.repeat(217) + '...')
  })

  it('leaves exactly 220 units unchanged even when a pair straddles the shorter truncation point', () => {
    const exact = prefix + '𠮷' + '灯具'
    expect(exact.length).toBe(220)
    const artifact = renderer.compileStaticSiteRelease(input(exact, 'B'.repeat(220)))
    expect(excerpt(artifact, 'zh-CN')).toBe(exact)
    expect(excerpt(artifact, 'en')).toBe('B'.repeat(220))
  })

  it('does not add an explicitly non-indexable page to either locale', () => {
    const artifact = renderer.compileStaticSiteRelease(input(split, english, true))
    for (const locale of locales) {
      const docs = documents(artifact, locale)
      expect(docs.length).toBeGreaterThan(0)
      expect(docs.map((doc) => doc.id)).not.toContain(`${locale}:${termsId}`)
    }
  })

  it('recompiles a changed RichText page into the same clean indexes as a fresh build', () => {
    const before = input('先前条款')
    const previous = renderer.compileStaticSiteRelease(before)
    const next = input(split)
    const incremental = compileIncrementalSiteRelease(previous, before, next, renderer.fullBlockRegistry)
    expect(incremental.mode).toBe('INCREMENTAL')
    expect(incremental.recompiledPageIds).toEqual([termsId])
    const full = renderer.compileStaticSiteRelease(next)
    for (const locale of locales) {
      const file = `search-index.${locale}.json`
      expect(incremental.artifact.files[file]).toEqual(full.files[file])
    }
    expect(excerpt(incremental.artifact, 'zh-CN')).toBe(prefix + '...')
  })
})
