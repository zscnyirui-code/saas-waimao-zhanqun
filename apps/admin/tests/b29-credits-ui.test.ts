// @vitest-environment happy-dom
// Batch 29 credits, what the screens say: the AI panel before the first request, one display rule for amounts, and a
// bank-transfer form that does not ask for a file it never sends.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { AiPanel } from '@/app/editor/ai-panel'
import { formatBillingCents } from '@/app/wallet/billing/wallet-billing-model'
import { validateBankTransferInput } from '@/app/wallet/topup/wallet-topup-model'

const panel = (status?: object) => {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(
    h(
      NextIntlClientProvider,
      { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en } as never,
      h(AiPanel, { data: { content: [], root: {} }, locale: 'en', onReplace() {}, ...(status ? { status } : {}) } as never) as ReactElement,
    ),
  )
  return root
}
const price = { inputUsdMicrosPerMtok: '39000000', outputUsdMicrosPerMtok: '156000000' }

describe('batch 29 credits, the screens', () => {
  it('says a real model costs credits, with the price, and drops the sandbox note', () => {
    const root = panel({ mode: 'paid', short: null, price })
    expect(root.textContent).not.toContain('sandbox proposer')
    expect(root.querySelector('[data-ai-cost]')?.textContent).toMatch(/credits.*39\.00.*156\.00/s)
    expect(root.querySelector('[data-ai-cost] a')?.getAttribute('href')).toBe('/wallet')
    expect(root.querySelector('[data-ai-short]')).toBeNull()
  })

  it.each([
    ['credits', '/wallet/topup'],
    ['budget', '/wallet/budget-invoice'],
  ])('links out when the %s are too low', (short, href) => {
    expect(panel({ mode: 'paid', short, price }).querySelector('[data-ai-short] a')?.getAttribute('href')).toBe(href)
  })

  it('keeps the sandbox note, and no price, when no model is used', () => {
    const root = panel({ mode: 'sandbox', short: null, price: null })
    expect(root.textContent).toContain('sandbox proposer')
    expect(root.querySelector('[data-ai-cost]')).toBeNull()
  })

  it('shows a fraction of a cent instead of rounding it away', () => {
    expect(formatBillingCents(21.9229, 'en', 'USD')).toBe('USD 0.219229')
    expect(formatBillingCents(2100, 'en', 'USD')).toBe('USD 21.00')
  })

  it('takes a bank transfer without a slip file, which the server never receives', () => {
    const res = validateBankTransferInput({ canSubmitTopup: true, amountMajor: '10', currency: 'USD', remittanceRef: 'TT-2026-001', slipFile: null })
    expect(res).toMatchObject({ ok: true, cleanFileName: '' })
  })
})
