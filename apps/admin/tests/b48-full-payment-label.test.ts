// Batch 48: no screen shows the stored text of a whole-amount milestone.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { shownPaymentLabel } from '@/lib/payment-label'

const SCREENS = [
  'components/desktop/sales-quotes.tsx',
  'app/customers/directory/contacts-directory-workbench.tsx',
  'app/finance/disputes/dispute-bankslip-workbench.tsx',
  'app/finance/disputes/refund-confirm-dialog.tsx',
  'app/quotes/payments/[requestId]/payment-request-detail-workbench.tsx',
]

describe('b48 full payment label', () => {
  it('words the label inside a longer line, in the screen language', () => {
    expect(shownPaymentLabel('100% Order Settlement · USD 2,400.00', 'zh-CN')).toBe('全款 · USD 2,400.00')
    expect(shownPaymentLabel('QT-2026-0001 · 100% Order Settlement', 'en')).toBe('QT-2026-0001 · Full payment')
    expect(shownPaymentLabel('30% deposit', 'zh-CN')).toBe('30% deposit')
  })

  it('is what every screen that shows a payment label calls', () => {
    for (const file of SCREENS) expect(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), file).toContain('shownPaymentLabel(')
  })
})
