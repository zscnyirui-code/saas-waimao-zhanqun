import type { PageData, PageDocument } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const registry = createStaticSiteRenderer().fullBlockRegistry
const kinds = ['InquiryForm', 'ContactForm', 'InquiryCart'] as const
type Kind = (typeof kinds)[number]
type Lang = 'en' | 'zh-CN'
const copy = (kind: Kind, lang: Lang) => `Fixture consent · ${kind} · ${lang}`

function form(kind: Kind, lang: Lang): PageData['content'][number] {
  const common = { id: `sample-${kind}`, _v: 1, title: kind, submitLabel: 'Send', consentText: copy(kind, lang) }
  if (kind === 'InquiryForm') return { type: kind, props: { ...common, extraFields: ['company'], successMessage: 'Received' } }
  if (kind === 'ContactForm') return { type: kind, props: { ...common, showPhone: false, showSubject: false } }
  return { type: kind, props: { ...common, emptyText: 'No items.' } }
}

function fixture(missingPrivacy = false) {
  const input = buildDemoCompileInput()
  const pages = input.site.pages
    .filter((page) => !missingPrivacy || page.type !== 'PRIVACY')
    .map((page) => {
      const d = page.document as PageDocument
      if (page.type === 'PRIVACY') {
        const loc = d.locales.en
        if (!loc) throw new Error('test fixture requires English')
        return {
          ...page,
          route: '/company/data-policy',
          document: { ...d, locales: { ...d.locales, en: { ...loc, root: { props: { ...loc.root.props, noindex: true } } } } },
        }
      }
      if (page.type !== 'CONTACT') return page
      const pageLocale = (lang: Lang): PageData => ({ root: { props: { title: 'Contact' } }, content: kinds.map((k) => form(k, lang)) })
      return { ...page, document: { ...d, locales: { en: pageLocale('en'), 'zh-CN': pageLocale('zh-CN') } } }
    })
  return compileStaticSiteRelease({ ...input, site: { ...input.site, pages } }, registry).files
}

describe('C10: the actual buyer form links to the configured privacy page in its locale', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    it.each(kinds)(`${locale} / %s links from the form without changing consent or the submit endpoint`, (kind) => {
      const files = fixture()
      const prefix = locale === 'en' ? '' : 'zh-CN/'
      const page = files[`${prefix}contact/index.html`]?.content ?? ''
      const target = `${prefix}company/data-policy`
      expect(files[`${target}/index.html`]?.content).toMatch(/<html\b/i)
      const forms = [...page.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].filter((match) => match[2]?.includes(copy(kind, locale)))
      expect(forms).toHaveLength(1)
      const [attributes, body] = [forms[0]?.[1] ?? '', forms[0]?.[2] ?? '']
      expect(attributes).toMatch(/\bmethod="post"/i)
      expect(attributes).toMatch(/\baction="\/_api\/inquiry"/)
      const checkbox = [...body.matchAll(/<input\b[^>]*>/gi)].map((match) => match[0]).find((tag) => /\bname="consent"/.test(tag)) ?? ''
      expect(checkbox).toMatch(/\btype="checkbox"/)
      expect(checkbox).toMatch(/\srequired(?=[\s=>])/)
      expect(checkbox).not.toMatch(/\schecked(?=[\s=>])/)
      const links = [...body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].filter((m) => m[1]?.replace(/\/$/, '') === `/${target}`)
      expect(links).toHaveLength(1)
      expect(links[0]?.[2]?.replace(/<[^>]*>/g, '')).toMatch(locale === 'en' ? /privacy/i : /隐私/)
    })
  }
  it('retains the release validator rather than fabricating a privacy URL when the referenced page is missing', () => {
    expect(() => fixture(true)).toThrowError(expect.objectContaining({ code: 'validation_failed' }))
  })
})
