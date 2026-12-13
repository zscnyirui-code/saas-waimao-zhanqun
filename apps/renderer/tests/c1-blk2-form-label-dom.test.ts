// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// Independent buyer-facing contract: resolve labels in a parsed document, not by comparing HTML strings.
import { type PageData, pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

type Block = PageData['content'][number]

const announcement = (id: string): Block => ({
  type: 'Announcement', props: { id, _v: 1, text: 'Delivery updates', tone: 'info' },
})
const subscribe: Block = { type: 'Subscribe', props: { id: 'updates', _v: 1, title: 'Product updates',
  consentText: 'Email me product updates.', buttonLabel: 'Subscribe', successMessage: 'Thank you.' } }
const search: Block = { type: 'UtilityMessage', props: { id: 'help', _v: 1, kind: 'search-results',
  title: 'Search results', actions: [] } }

function compileHome(blocks: Block[]): Document {
  const input = buildDemoCompileInput()
  const pages = input.site.pages.map(page => {
    if (page.type !== 'HOME') return page
    const doc = pageDocumentSchema.parse(page.document)
    const en = doc.locales.en
    if (!en) throw new Error('test fixture must include English')
    return { ...page, document: { ...doc, locales: { ...doc.locales, en: { ...en, content: [...blocks, ...en.content] } } } }
  })
  const release = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site: { ...input.site, pages } })
  const html = release.files['index.html']?.content
  if (!html) throw new Error('default-language homepage was not compiled')
  // Inert parsing; no navigation, network, subscription request, or form submission.
  return new DOMParser().parseFromString(html, 'text/html')
}

function fieldIsNamed(doc: Document, selector: string) {
  const input = doc.querySelector<HTMLInputElement>(selector)
  if (!input) throw new Error('compiled buyer form is missing ' + selector)
  const form = input.form
  if (!form) throw new Error('control has no owning form')
  const labels = [...form.querySelectorAll('label')].filter(label => label.control === input)
  // Both valid HTML patterns work: explicit for/id or an input wrapped in its label.
  expect(labels.length, 'a nonempty label in the same form resolves to this control').toBeGreaterThan(0)
  expect(labels.some(label => (label.textContent ?? '').trim().length > 0)).toBe(true)
  const byControl = Array.from(input.labels ?? [])
  expect(labels.some(label => byControl.includes(label)), 'control exposes the same label through its DOM labels property').toBe(true)
  if (input.id) {
    const owners = [...doc.querySelectorAll('[id]')].filter(el => el.id === input.id)
    expect(owners.length, 'an assigned control ID is unique in the entire document').toBe(1)
    expect(doc.getElementById(input.id) === input).toBe(true)
  }
  return form
}

describe('C1-BLK2: form labels in the compiled buyer page', () => {
  it('ordinary page: subscription and search have real labels and default-language search stays GET /search', () => {
    const doc = compileHome([announcement('notice'), subscribe, search])
    fieldIsNamed(doc, '#updates input[type="email"]')
    const form = fieldIsNamed(doc, '#help input[name="q"]')
    expect(form.method.toLowerCase()).toBe('get')
    expect(form.getAttribute('action')).toBe('/search')
  })

  it('subscription email remains named when an earlier announcement uses the distinct block ID updates-email', () => {
    const doc = compileHome([announcement('updates-email'), subscribe])
    expect(doc.querySelector('.block-announcement')?.id).toBe('updates-email')
    fieldIsNamed(doc, '#updates input[type="email"]')
  })

  it('search query remains named when an earlier announcement uses the distinct block ID help-q', () => {
    const doc = compileHome([announcement('help-q'), search])
    expect(doc.querySelector('.block-announcement')?.id).toBe('help-q')
    fieldIsNamed(doc, '#help input[name="q"]')
  })
})
