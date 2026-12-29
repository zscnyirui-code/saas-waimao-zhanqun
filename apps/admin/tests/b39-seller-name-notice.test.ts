// Before a quote goes out under a Chinese company name only, the send dialog says so and links to the field.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import zh from '@/app/mobile/quotes/messages/zh-CN.json'
import { QuoteSendConfirmDialog } from '@/app/mobile/quotes/quote-send-dialogs'
import { parseQuoteSummaryItem } from '@/app/mobile/quotes/quote-send-model'

const raw = { id: 'q1', kind: 'PI', status: 'DRAFT', currency: 'USD', totalMinor: '100', locale: 'en', lineCount: 1 }
const dialog = (sellerNameMissing: boolean) =>
  renderToStaticMarkup(
    createElement(QuoteSendConfirmDialog, {
      open: true,
      onOpenChange: () => {},
      locale: 'zh-CN',
      copy: zh,
      quote: parseQuoteSummaryItem({ ...raw, sellerNameMissing }),
      lines: [],
      priceExpiryMessage: null,
      sending: false,
      sendError: null,
      onConfirmSend: () => {},
    }),
  )

describe('a quote with no English company name', () => {
  it('is pointed out before sending, with a link to the field, and can still be sent', () => {
    expect(dialog(true)).toContain('href="/settings/profile-brand#company-name-en"')
    expect(dialog(false)).not.toContain('/settings/profile-brand')
  })

  it.each(['app/quotes/editor/[quoteId]/quote-editor-workbench.tsx', 'components/desktop/sales-quotes.tsx', 'components/mobile/mobile-approval-workbench.tsx'])(
    'is pointed out where %s sends',
    (file) => {
      expect(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')).toContain('<SellerNameNotice')
    },
  )

  it('has the linked field on the company profile page', () => {
    expect(readFileSync(new URL('../src/app/settings/profile-brand/company-profile-card.tsx', import.meta.url), 'utf8')).toContain(
      "const enId = 'company-name-en'",
    )
  })
})
