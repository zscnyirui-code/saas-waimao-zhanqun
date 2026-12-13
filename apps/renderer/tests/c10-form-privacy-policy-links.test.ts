import type { SiteLocale } from '@platform/core'
import type { PageData, PageDocument } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, compileIncrementalSiteRelease, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const registry = createStaticSiteRenderer().fullBlockRegistry
const kinds = ['InquiryForm', 'ContactForm', 'InquiryCart'] as const
const locales = ['en', 'zh-CN', 'zh-TW'] as const

type Kind = (typeof kinds)[number]
type TestedLocale = (typeof locales)[number]

const EXPECTED_LINK_PATTERN: Readonly<Record<TestedLocale, RegExp>> = {
  en: /^Privacy policy$/i,
  'zh-CN': /^隐私政策$/,
  'zh-TW': /^隱私權政策$/,
}

const consentCopy = (kind: Kind, locale: TestedLocale): string => `Fixture consent · ${kind} · ${locale}`

function buildFormBlock(kind: Kind, locale: TestedLocale): PageData['content'][number] {
  const common = {
    id: `sample-${kind.toLowerCase()}`,
    _v: 1,
    title: `${kind} (${locale})`,
    submitLabel: 'Send',
    consentText: consentCopy(kind, locale),
  }
  if (kind === 'InquiryForm') {
    return { type: kind, props: { ...common, extraFields: ['company'], successMessage: 'Received' } }
  }
  if (kind === 'ContactForm') {
    return { type: kind, props: { ...common, showPhone: false, showSubject: false } }
  }
  return { type: kind, props: { ...common, emptyText: 'No items.' } }
}

function buildInput(opts?: { privacyRoute?: string; missingPrivacy?: boolean }): CompileInput {
  const base = buildDemoCompileInput()
  const privacyRoute = opts?.privacyRoute ?? '/company/data-policy'
  const missingPrivacy = opts?.missingPrivacy ?? false

  const settings = {
    ...base.site.settings,
    locales: [...locales] as SiteLocale[],
  }

  const pages = base.site.pages
    .filter((page) => !missingPrivacy || page.type !== 'PRIVACY')
    .map((page) => {
      const doc = page.document as PageDocument
      const enDoc = doc.locales.en
      const zhCnDoc = doc.locales['zh-CN']
      if (!enDoc || !zhCnDoc) throw new Error('demo fixture requires en and zh-CN locales')

      if (page.type === 'PRIVACY') {
        return {
          ...page,
          route: privacyRoute,
          document: {
            ...doc,
            locales: {
              en: { ...enDoc, root: { props: { ...enDoc.root.props, noindex: true } } },
              'zh-CN': zhCnDoc,
              'zh-TW': { ...zhCnDoc, root: { props: { ...zhCnDoc.root.props, title: '隱私權政策' } } },
            },
          },
        }
      }

      if (page.type !== 'CONTACT') {
        return {
          ...page,
          document: {
            ...doc,
            locales: {
              ...doc.locales,
              'zh-TW': zhCnDoc,
            },
          },
        }
      }

      const contactForLocale = (loc: TestedLocale): PageData => ({
        root: { props: { title: `Contact ${loc}` } },
        content: kinds.map((kind) => buildFormBlock(kind, loc)),
      })

      return {
        ...page,
        document: {
          ...doc,
          locales: {
            en: contactForLocale('en'),
            'zh-CN': contactForLocale('zh-CN'),
            'zh-TW': contactForLocale('zh-TW'),
          },
        },
      }
    })

  return {
    ...base,
    site: { settings, pages },
  }
}

describe('C10-03: buyer forms link to the site-configured privacy policy route in the active locale', () => {
  const compiledFiles = compileStaticSiteRelease(buildInput(), registry).files

  for (const locale of locales) {
    it.each(kinds)(
      `${locale} / %s renders localized privacy link outside checkbox label while preserving unchecked required consent and /_api/inquiry`,
      (kind) => {
        const prefix = locale === 'en' ? '' : `${locale}/`
        const contactHtml = compiledFiles[`${prefix}contact/index.html`]?.content ?? ''
        const expectedTarget = `${prefix}company/data-policy`

        expect(compiledFiles[`${expectedTarget}/index.html`]?.content).toMatch(/<html\b/i)

        const matchingForms = [...contactHtml.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].filter((match) => match[2]?.includes(consentCopy(kind, locale)))
        expect(matchingForms).toHaveLength(1)

        const attributes = matchingForms[0]?.[1] ?? ''
        const body = matchingForms[0]?.[2] ?? ''

        expect(attributes).toMatch(/\bmethod="post"/i)
        expect(attributes).toMatch(/\baction="\/_api\/inquiry"/)
        expect(attributes).toMatch(/\bdata-inquiry-form="true"/)

        const checkbox = [...body.matchAll(/<input\b[^>]*>/gi)].map((match) => match[0]).find((tag) => /\bname="consent"/.test(tag)) ?? ''
        expect(checkbox).toMatch(/\btype="checkbox"/)
        expect(checkbox).toMatch(/\srequired(?=[\s=>])/)
        expect(checkbox).not.toMatch(/\schecked(?=[\s=>])/i)

        // 遵循 modern-web-guidance（forms / html / accessibility）：交互链接位于表单同意区但不包裹在 checkbox 的 <label> 内
        const labelsWithConsent = [...body.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)].filter((m) => m[1]?.includes('name="consent"'))
        expect(labelsWithConsent).toHaveLength(1)
        expect(labelsWithConsent[0]?.[1]).not.toMatch(/<a\b/i)

        const allLinks = [...body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
        const privacyLinks = allLinks.filter((m) => m[1]?.replace(/\/$/, '') === `/${expectedTarget}`)
        expect(privacyLinks).toHaveLength(1)
        expect(body).not.toContain('href="/privacy"')
        expect(body).not.toContain(`href="/${prefix}privacy"`)

        const visibleText = (privacyLinks[0]?.[2] ?? '').replace(/<[^>]*>/g, '').trim()
        expect(visibleText).toMatch(EXPECTED_LINK_PATTERN[locale])
      },
    )
  }

  it('keeps incremental release form privacy links synchronized when the configured PRIVACY page route changes', () => {
    const prevInput = buildInput({ privacyRoute: '/company/data-policy' })
    const prevArtifact = compileStaticSiteRelease(prevInput, registry)

    const nextInput = buildInput({ privacyRoute: '/legal/buyer-privacy' })
    const fullNext = compileStaticSiteRelease(nextInput, registry)
    const incrementalNext = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, registry)

    expect(incrementalNext.artifact.files['contact/index.html']?.content).toContain('href="/legal/buyer-privacy"')
    expect(incrementalNext.artifact.files['zh-CN/contact/index.html']?.content).toContain('href="/zh-CN/legal/buyer-privacy"')
    expect(incrementalNext.artifact.files['zh-TW/contact/index.html']?.content).toContain('href="/zh-TW/legal/buyer-privacy"')
    expect(incrementalNext.artifact.files['contact/index.html']).toEqual(fullNext.files['contact/index.html'])
    expect(incrementalNext.artifact.files['zh-CN/contact/index.html']).toEqual(fullNext.files['zh-CN/contact/index.html'])
  })

  it('rejects release compilation via validateSite rather than fabricating a fallback privacy URL when the referenced PRIVACY page is missing', () => {
    expect(() => compileStaticSiteRelease(buildInput({ missingPrivacy: true }), registry)).toThrowError(expect.objectContaining({ code: 'validation_failed' }))
  })
})
