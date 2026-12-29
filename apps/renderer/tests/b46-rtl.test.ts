// Batch 46: on a right-to-left page, untranslated product text, company names, phone numbers and measures keep their
// own order. Checked on the compiled pages; the visual order was checked in Chromium (retest entries 920 on).
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'
import { isolateLtrText } from '../src/rtl-isolate.ts'
import { ARABIC_STARTING_LATIN, COMPANY, EMAIL, PHONE, SUMMARY, site } from './b46-rtl-site.ts'

const registry = createStaticSiteRenderer().fullBlockRegistry
const release = compileStaticSiteRelease(site(), registry)
const page = (path: string) => release.files[path]?.content ?? ''

describe('right-to-left pages', () => {
  it('keep English product text, the company name and contact details in their own order', () => {
    const home = page('ar/index.html')
    expect(home).toContain(`<bdi>${SUMMARY}</bdi>`)
    expect(home).toContain(`<bdi>${COMPANY}</bdi>`)
    expect(home).toContain('<bdi>Used to reply only.</bdi>')
    expect(home).toContain(`<span>${EMAIL}</span> | <span><bdi>${PHONE}</bdi></span>`)
    expect(page('ar/products/panel/index.html')).toContain('<bdi>LED Panels (600 mm)</bdi>')
    expect(page('ar/inquiry/index.html')).toContain(`<bdi>${COMPANY}</bdi>`)
  })

  it('isolate a phone number inside an Arabic sentence, and leave a sentence that starts in Latin letters right-to-left', () => {
    const home = page('ar/index.html')
    expect(home).toContain(`<bdi>${PHONE}</bdi> أو ${EMAIL}. الطراز LP-600/40W.`)
    expect(home).toContain(`<p>${ARABIC_STARTING_LATIN}</p>`)
  })

  it('isolate once, and never inside a title, a script or a form value', () => {
    for (const [path, file] of Object.entries(release.files)) {
      if (!path.startsWith('ar/') || !path.endsWith('.html')) continue
      expect(file.content, path).not.toContain('<bdi><bdi>')
      for (const [inside] of file.content.matchAll(/<(title|script|style|textarea|option)\b[^>]*>[\s\S]*?<\/\1>/g)) expect(inside).not.toContain('<bdi>')
      expect(isolateLtrText(file.content)).toBe(file.content)
    }
  })

  it('handle entities, brackets and abbreviations', () => {
    const run = (text: string) => isolateLtrText(`<html lang="ar" dir="rtl"><body><p>${text}</p></body></html>`).split('<p>')[1]?.split('</p>')[0]
    expect(run('A &amp; B, 2 &lt; 3.')).toBe('<bdi>A &amp; B, 2 &lt; 3.</bdi>')
    expect(run('المقاس (600 × 600 mm) فقط')).toBe('المقاس <bdi>(600 × 600 mm)</bdi> فقط')
    expect(run('مثال (السعر USD 1,200.00) هنا')).toBe('مثال (السعر <bdi>USD 1,200.00</bdi>) هنا')
    expect(run('حتى 2027-01-05 فقط')).toBe('حتى <bdi>2027-01-05</bdi> فقط')
    expect(run('من Lumen Co., Ltd. إلى')).toBe('من <bdi>Lumen Co., Ltd.</bdi> إلى')
    expect(run('من شركة A&amp;B Trading.')).toBe('من شركة <bdi>A&amp;B Trading</bdi>.')
  })

  it('keep the order of a message time on the quote page, with a rule only the right-to-left page carries', () => {
    const demo = buildDemoCompileInput()
    const quote = createStaticSiteRenderer().compileStaticSiteRelease({
      ...demo,
      buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
      site: { ...demo.site, settings: { ...demo.site.settings, locales: ['en', 'ar'] } },
    })
    expect(quote.files['ar/quote/index.html']?.content).toContain('[data-quote-messages] time { display: block; direction: ltr;')
    expect(quote.files['quote/index.html']?.content).not.toContain('[dir="rtl"] [data-quote-messages]')
  })

  it('leave left-to-right pages as they were', () => {
    const english = compileStaticSiteRelease(site(['en']), registry)
    for (const [path, file] of Object.entries(english.files)) {
      if (path.endsWith('.html')) expect(file.content, path).not.toContain('<bdi>')
    }
    expect(page('index.html')).not.toContain('<bdi>')
  })
})
