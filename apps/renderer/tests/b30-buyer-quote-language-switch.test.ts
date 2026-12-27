// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// Batch 30: changing language on a mailed quote or payment link must keep the buyer on the same quote.
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const TOKEN = 'b30-language-switch-token-0123456789'
const demo = buildDemoCompileInput()
const release = createStaticSiteRenderer().compileStaticSiteRelease({
  ...demo,
  buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
  site: { ...demo.site, settings: { ...demo.site.settings, locales: [...new Set([...demo.site.settings.locales, 'ar' as const])] } },
})

function pillsAfterScript(file: string, search: string) {
  const html = release.files[file]?.content
  if (typeof html !== 'string') throw new Error(`Missing compiled page ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const win = {
    addEventListener: () => {},
    location: { pathname: `/${file.replace(/\/index\.html$/, '')}`, search },
    fetch: () => new Promise(() => {}),
    document: doc,
    URLSearchParams,
    FormData,
    setTimeout,
    clearTimeout,
  }
  for (const [, src] of html.matchAll(/<script[^>]*\ssrc="\/([^"]+)"/g)) {
    const code = release.files[src ?? '']?.content
    if (typeof code === 'string' && code.includes('data-live-quote-entry')) runInNewContext(code, { ...win, window: win }, { timeout: 1000 })
  }
  return [...doc.querySelectorAll('a.bt-lang-pill')].map((a) => a.getAttribute('href') ?? '')
}

describe('language switcher on the buyer quote pages', () => {
  it.each([
    ['quote/index.html', ['/quote', '/ar/quote']],
    ['ar/quote/index.html', ['/quote', '/ar/quote']],
    ['quote/checkout/index.html', ['/quote/checkout', '/ar/quote/checkout']],
    ['ar/quote/checkout/index.html', ['/quote/checkout', '/ar/quote/checkout']],
  ])('%s keeps the token in every language link, only in the browser', (file, targets) => {
    const hrefs = pillsAfterScript(file, `?token=${TOKEN}`)
    for (const target of targets) expect(hrefs).toContain(`${target}?token=${TOKEN}`)
    expect(release.files[file]?.content).not.toContain(TOKEN)
  })

  it('leaves the language links alone when there is no token', () => {
    expect(pillsAfterScript('quote/index.html', '')).toContain('/ar/quote')
  })
})
