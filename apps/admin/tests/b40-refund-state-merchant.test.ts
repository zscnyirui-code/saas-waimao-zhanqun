// @vitest-environment happy-dom
// A merchant reads what happens next to a refund request, is led there by the notice, and is not told refunds are impossible.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import en from '@/app/wallet/refund-dispute/messages.en.json'
import zh from '@/app/wallet/refund-dispute/messages.zh-CN.json'
import invoiceEn from '@/app/wallet/refund-invoice-sample/messages.en.json'
import { WalletOwnRequestsPanel } from '@/app/wallet/refund-invoice-sample/wallet-own-requests-panel'
import { resolveEventRouteAndCategory } from '@/components/ui/notification-drawer-model'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const row = (number: string, status: string, detail: string | null = null) => ({
  number,
  kind: 'REFUND' as const,
  submittedAt: '2026-01-01T00:00:00.000Z',
  amountDisplay: 'USD 10.00',
  detail,
  status,
})

describe('merchant refund state', () => {
  it('shows the state, the refusal reason and the next step', async () => {
    const host = document.body.appendChild(document.createElement('div'))
    await act(async () =>
      createRoot(host).render(
        createElement(WalletOwnRequestsPanel, {
          copy: invoiceEn,
          locale: 'en',
          requests: [row('RFD-1', 'APPROVED'), row('RFD-2', 'REJECTED', 'What is left is compensation credit.')],
        }),
      ),
    )
    const [approved, refused] = Array.from(host.querySelectorAll('[data-own-request]'), (li) => li.textContent ?? '')
    expect(approved).toContain('will transfer it to you by hand')
    expect(refused).toContain('What is left is compensation credit.')
    expect(refused).toContain('Nothing was taken from your wallet.')
  })

  it('leads the notice to that page and does not deny refunds on the dispute page', () => {
    expect(resolveEventRouteAndCategory('refund_request.decided').targetHref).toBe('/wallet/refund-invoice-sample')
    expect(en.notices.pspUnconnectedBody).toContain('send a refund request')
    for (const section of [en.refundSection, zh.refundSection]) {
      const shown = [section.title, section.subtitle, section.pspUnconnectedInline, section.routesHeading, section.routesEmpty].join(' ')
      expect(shown).not.toMatch(/original|manual support tickets only|原路|原支付|仅支持账本核对/i)
    }
  })
})
