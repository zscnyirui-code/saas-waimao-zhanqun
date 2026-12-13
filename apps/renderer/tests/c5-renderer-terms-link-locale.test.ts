// J2-03: public buyer-site output, not implementation strings or prototype markup.
import { pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const cases = [
  { locale: 'en', prefix: '', label: 'Terms of Use', body: 'Merchant-authored terms for this storefront.' },
  { locale: 'zh-CN', prefix: '/zh-CN', label: '条款', body: '此处为商家自行填写的条款正文。' },
  { locale: 'zh-TW', prefix: '/zh-TW', label: '條款', body: '此處為商家自行填寫的條款正文。' },
] as const
// Deliberately not /terms: navigation must still honor the configured page's route.
const termsRoute = '/buyer-agreement'
const renderer = createStaticSiteRenderer()

function fixture(homeTitle?: string): CompileInput {
  const input = buildDemoCompileInput()
  const { settings, pages } = input.site
  return {
    ...input,
    site: {
      settings: { ...settings, locales: cases.map(({ locale }) => locale) },
      pages: pages.map((page) => {
        const document = pageDocumentSchema.parse(page.document)
        const cn = document.locales['zh-CN']
        if (!cn) throw new Error('Missing demo locale')
        document.locales['zh-TW'] = cn
        if (page.id === settings.footer.legal.termsPageId) {
          for (const { locale, body } of cases) {
            document.locales[locale] = {
              root: { props: { title: 'Merchant legal document' } },
              content: [
                {
                  type: 'RichText',
                  props: { id: 'merchant-legal-body', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: body }] }] } },
                },
              ],
            }
          }
          return { ...page, route: termsRoute, document }
        }
        if (page.type === 'HOME' && homeTitle && document.locales.en) document.locales.en.root.props.title = homeTitle
        return { ...page, document }
      }),
    },
  }
}

function htmlAt(artifact: CompiledReleaseArtifact, route: string) {
  const path = `${route.replace(/^\//, '')}/index.html`.replace(/^\//, '')
  const file = artifact.files[path]
  if (!file) throw new Error(`Missing compiled route: ${route}`)
  return file.content
}

function termsLabels(html: string, expectedHref: string) {
  const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i)?.[1] ?? ''
  return [...footer.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .filter(([, href]) => href === expectedHref)
    .map(([, , label]) => label?.replace(/<[^>]+>/g, '').trim())
}

const input = fixture()
const baseline = renderer.compileStaticSiteRelease(input)

describe('C5: terms link in compiled storefront footers', () => {
  it.each(cases)('renders the $locale label on the correct localized navigation target', ({ prefix, label }) => {
    const home = htmlAt(baseline, prefix)
    expect(termsLabels(home, prefix + termsRoute)).toEqual([label])
  })

  it.each(cases)('preserves the merchant-authored $locale legal body at the linked destination', ({ prefix, body }) => {
    const html = htmlAt(baseline, prefix + termsRoute)
    expect(html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]).toContain(body)
  })

  it('uses the localized label on an actually rebuilt incremental page', () => {
    const next = fixture('Updated home page')
    const output = compileIncrementalSiteRelease(baseline, input, next, renderer.fullBlockRegistry)
    const homeId = next.site.pages.find((page) => page.type === 'HOME')?.id
    expect(output.mode).toBe('INCREMENTAL')
    expect(output.recompiledPageIds).toContain(homeId)
    expect(termsLabels(htmlAt(output.artifact, '/zh-TW'), `/zh-TW${termsRoute}`)).toEqual(['條款'])
  })
})
