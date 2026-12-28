// B2-09: a generated page that only listed certificates goes with them: its address, the menu and footer entry, the sitemap.

import { describe, expect, it } from 'vitest'
import { certificatePageGone, markCertificateOnlyPages, withoutLapsedCertificates, withoutLapsedSitemapEntries } from '../src/certificate-marks.ts'

const BASE = 'https://lamp.example'
const MARK = '0759fe73:2027-01-17:o'
const page = (extra = '') =>
  `<head>${extra}</head><header><nav><ul><li><a href="/">Home</a></li><li><a href="/zh-CN/factory" aria-current="page">工厂</a></li></ul></nav></header><main><p>See <a href="/factory">our factory</a></p></main><footer><a href="${BASE}/factory/">Factory</a></footer>`
const sitemap = `<urlset>\n  <url>\n    <loc>${BASE}/</loc>\n  </url>\n  <url>\n    <loc>${BASE}/factory</loc>\n  </url>\n</urlset>`
const files = (factory: string) => ({
  'index.html': { content: page(), contentType: 'text/html' },
  'factory/index.html': { content: page(factory), contentType: 'text/html' },
  'zh-CN/factory/index.html': { content: page(factory), contentType: 'text/html' },
  'sitemap.xml': { content: sitemap, contentType: 'application/xml' },
})

describe('a generated page that only listed certificates', () => {
  it('leaves a site without such a page byte for byte', () => {
    const site = files('')
    const before = JSON.stringify(site)
    markCertificateOnlyPages(site, BASE)
    expect(JSON.stringify(site)).toBe(before)
  })

  it('takes its menu, footer and sitemap entries with it, and only those', () => {
    const site = files(`<meta name="cert-page" content="${MARK}">`)
    markCertificateOnlyPages(site, BASE)
    const home = site['index.html'].content
    const map = site['sitemap.xml'].content
    for (const today of ['2027-01-16', '2027-01-17']) {
      const over = today === '2027-01-17'
      const shown = withoutLapsedCertificates(home, today, null)
      expect(shown.includes('工厂')).toBe(!over)
      expect(shown.includes('>Factory</a>')).toBe(!over)
      // the merchant's own words stay
      expect(shown).toContain('See <a href="/factory">our factory</a>')
      expect(shown).toContain('>Home</a>')
      expect(certificatePageGone(site['factory/index.html'].content, today, null)).toBe(over)
      expect(withoutLapsedSitemapEntries(map, today, null).includes('/factory</loc>')).toBe(!over)
      expect(withoutLapsedSitemapEntries(map, today, null)).toContain(`${BASE}/</loc>`)
    }
    expect(certificatePageGone(home, '2099-01-01', null)).toBe(false)
  })
})
