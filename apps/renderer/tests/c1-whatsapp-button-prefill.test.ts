// J2-03: inspect the buyer site's compiled anchor, without following it or contacting a provider.
import { pageDocumentSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const number = '+12025550128'
const label = 'Ask about this product'
const message = '报价 A+B & SKU#42? 20% off / 样品 🧰'

function buttonHref(whatsapp?: string, prefillMessage?: string) {
  const input = buildDemoCompileInput()
  const { settings, pages } = input.site
  const site = {
    settings: { ...settings, contact: { ...settings.contact, whatsapp } },
    pages: pages.map((page) => {
      if (page.type !== 'HOME') return page
      const document = pageDocumentSchema.parse(page.document)
      const en = document.locales.en
      if (!en) throw new Error('Missing English home page')
      en.content.push({
        type: 'WhatsAppButton',
        props: { id: 'fixture-wa', _v: 1, label, position: 'inline', ...(prefillMessage === undefined ? {} : { prefillMessage }) },
      })
      return { ...page, document }
    }),
  }
  const artifact = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site })
  const html = artifact.files['index.html']?.content ?? ''
  const anchor = [...html.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/gi)].find(([, , text]) => text === label)
  const href = anchor?.[1]?.match(/\bhref="([^"]+)"/i)?.[1]
  if (!href) throw new Error('Missing rendered WhatsApp button href')
  return href.replaceAll('&amp;', '&')
}

describe('C1: compiled WhatsApp button uses the merchant’s optional prefill', () => {
  it('preserves one message through URL decoding without changing the recipient or fragment', () => {
    const url = new URL(buttonHref(number, message))
    expect(url.origin + url.pathname).toBe('https://wa.me/12025550128')
    expect(url.hash).toBe('')
    expect([...url.searchParams]).toEqual([['text', message]])
  })

  it.each([undefined, ''])('keeps the original recipient-only URL when prefill is %s', (prefill) => {
    expect(buttonHref(number, prefill)).toBe('https://wa.me/12025550128')
  })

  it('keeps the local inquiry fallback without leaking the prefill when there is no number', () => {
    expect(buttonHref(undefined, message)).toBe('#inquiry')
  })
})
