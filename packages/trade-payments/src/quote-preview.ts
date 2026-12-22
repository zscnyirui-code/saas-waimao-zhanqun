// @platform/trade-payments 双语报价单 HTML/纯文本术语与指定地点安全预览辅助（E1-01）

import type { QuoteVersionRecord } from './types.ts'

export type QuotePreviewLocale = 'zh-CN' | 'en'

function escapeHtml(raw: string): string {
  return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export interface QuoteIncotermPreview {
  readonly locale: QuotePreviewLocale
  readonly quoteNumber: string
  readonly version: number
  readonly incotermDisplay: string
  readonly html: string
  readonly plainText: string
}

/** 渲染报价单贸易术语与可选指定地点的中英 HTML（转义防 XSS）及纯文本预览 */
export function renderQuoteIncotermPreview(quote: QuoteVersionRecord, locale: QuotePreviewLocale): QuoteIncotermPreview {
  const isZh = locale === 'zh-CN'
  const incotermLabel = isZh ? '贸易术语' : 'Incoterm'
  const quoteLabel = isZh ? '报价单号' : 'Quote'
  const versionLabel = isZh ? '版本' : 'Version'
  const incotermDisplay = quote.incotermPlace ? `${quote.incoterm} — ${quote.incotermPlace}` : quote.incoterm

  const safeQuoteNumber = escapeHtml(quote.quoteNumber)
  const safeIncotermDisplay = escapeHtml(incotermDisplay)
  const safeTaxHint = escapeHtml(quote.taxResponsibilityHint)

  const html = [
    `<section class="quote-incoterm-preview" data-locale="${locale}">`,
    `  <p><strong>${escapeHtml(quoteLabel)}:</strong> ${safeQuoteNumber} | <strong>${escapeHtml(versionLabel)}:</strong> v${quote.version} | <strong>${escapeHtml(incotermLabel)}:</strong> ${safeIncotermDisplay}</p>`,
    `  <p class="tax-hint">${safeTaxHint}</p>`,
    '</section>',
  ].join('\n')

  const plainText = [
    `${quoteLabel}: ${quote.quoteNumber} | ${versionLabel}: v${quote.version} | ${incotermLabel}: ${incotermDisplay}`,
    quote.taxResponsibilityHint,
  ].join('\n')

  return {
    locale,
    quoteNumber: quote.quoteNumber,
    version: quote.version,
    incotermDisplay,
    html,
    plainText,
  }
}
