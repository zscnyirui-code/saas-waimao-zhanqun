import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ApprovalQuoteFacts } from '@/app/automation/approvals/approval-quote-facts'
import en from '@/app/automation/approvals/messages.en.json'

describe('the line count on an approval card', () => {
  it.each([
    [1, '1 item'],
    [2, '2 items'],
  ])('%i reads "%s"', (lineCount, words) => {
    const quote = { href: '/quotes/editor/q', number: null, buyer: null, lines: [], lineCount, total: 'USD 1.00' }
    const html = renderToStaticMarkup(createElement(ApprovalQuoteFacts, { copy: en as never, quote: quote as never, brief: true }))
    expect(html).toContain(`>${words}<`)
  })
})
