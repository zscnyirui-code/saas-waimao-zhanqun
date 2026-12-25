// The proforma PDF merchants download carries no verification link or QR code, so /help must not say it does.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getHelpArticleBySlug } from '../src/components/detail-pages/detail-pages-model'
import { WwwHelpPage } from '../src/components/www-help-page'

const CLAIM = {
  'zh-CN': /扫码|核验页|核验入口|核验链接(?!或二维码)|防电诈核验|锁定.{0,10}收款/,
  en: /scan-to-verify|verification route|verification link(?! or QR)|lock(ed|ing)? .{0,30}(bank|beneficiary)/i,
} as const

describe.each(['en', 'zh-CN'] as const)('invoice verification claim (%s)', (locale) => {
  it('/help claims no verification on downloaded invoices and says what to do instead', () => {
    const html = renderToStaticMarkup(
      createElement(WwwHelpPage, { locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    expect(html).not.toMatch(CLAIM[locale])
    expect(html).toContain(locale === 'en' ? 'no verification link or QR code' : '不含核验链接或二维码')
  })

  it('/help/payments claims no verification either', () => {
    const article = JSON.stringify(getHelpArticleBySlug('payments', locale))
    expect(article).not.toMatch(CLAIM[locale])
    expect(article).toContain(locale === 'en' ? 'no verification link or QR code' : '不含核验链接或二维码')
  })
})
