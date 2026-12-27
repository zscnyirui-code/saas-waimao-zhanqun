// C5-07: on a right-to-left page, Latin names, e-mail addresses and what the buyer types keep their own direction.
import { describe, expect, it } from 'vitest'
import { siteChrome } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const demo = buildDemoCompileInput()
const release = createStaticSiteRenderer().compileStaticSiteRelease({
  ...demo,
  buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
  site: {
    ...demo.site,
    settings: {
      ...demo.site.settings,
      locales: [...new Set([...demo.site.settings.locales, 'ar' as const])],
      footer: {
        ...demo.site.settings.footer,
        copyright: { ...demo.site.settings.footer.copyright, ar: `Northlight Co., Ltd. ${siteChrome('ar').rights}` },
      },
    },
  },
})
const css = (file: string) =>
  Object.entries(release.files)
    .filter(([name]) => name === file || name.endsWith('.css'))
    .map(([, f]) => String(f.content))
    .join('\n')

describe('C5-07 text direction on Arabic pages', () => {
  it('site pages isolate the site name and form fields; e-mail and phone stay left to right', () => {
    const styles = css('ar/index.html')
    expect(styles).toMatch(/\[dir="rtl"\] :is\(\.brand-link span, input, textarea\) \{ unicode-bidi: plaintext/)
    expect(styles).toMatch(/\[dir="rtl"\] :is\(input\[type="email"\], input\[type="tel"\]\) \{ direction: ltr/)
  })

  it('keeps the company name of the copyright line whole on the Arabic page only', () => {
    expect(String(release.files['ar/index.html']?.content)).toContain(`<p><bdi>Northlight Co., Ltd.</bdi> ${siteChrome('ar').rights}</p>`)
    expect(String(release.files['index.html']?.content)).not.toContain('<bdi>')
  })

  it('buyer pages isolate the site name and footer line', () => {
    expect(css('ar/quote/index.html')).toMatch(/:is\(\.bt-brand, \.bt-footer-inner p, input, textarea\) \{ unicode-bidi: plaintext/)
  })
})
