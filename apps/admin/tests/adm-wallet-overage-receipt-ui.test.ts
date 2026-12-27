// @vitest-environment happy-dom
// The overage dialog of /wallet/refund-dispute shows a receipt only for a decision the server recorded.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WalletRefundDisputeWorkbench } from '../src/app/wallet/refund-dispute/wallet-refund-dispute-workbench'

vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))

const SNAPSHOT = {
  pspConnected: false,
  ledgerConnected: true,
  balance: { settledBalanceMinor: '5000', pendingArrivalMinor: '0', frozenHoldMinor: '100', nonRefundableGrantMinor: '0', currency: 'USD' as const },
  sourceRoutes: [],
  usageCharges: [],
  overageHolds: [{ id: 'HLD-A518AAAA', taskTitle: 'social.publish', approvedBudgetMinor: '100', requestedTotalMinor: '150', currency: 'USD' as const }],
}

const failures: [string, () => Promise<Response>][] = [
  ['404', async () => new Response(null, { status: 404 })],
  ['501', async () => new Response(null, { status: 501 })],
  ['503', async () => new Response(null, { status: 503 })],
  ['a network error', async () => Promise.reject(new TypeError('offline'))],
  ['a success without a receipt', async () => Response.json({})],
]

describe('overage decision receipt', () => {
  let host: HTMLElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const rejectWith = async (answer: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(answer))
    const children = h(WalletRefundDisputeWorkbench, { locale: 'en', initialSnapshot: SNAPSHOT })
    await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-overage-overlay"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="reject-overage"]')?.click())
    for (let i = 0; i < 5; i++) await act(async () => Promise.resolve())
  }

  it.each(failures)('keeps the item open and shows the error after %s', async (_name, answer) => {
    await rejectWith(answer)
    expect(host.querySelector('[data-section="overage-receipt"]')).toBeNull()
    expect(host.querySelector('[data-overage-submit-error]')).not.toBeNull()
    expect(host.querySelector<HTMLDialogElement>('dialog#wallet-overage-overlay')?.open).toBe(true)
    expect(host.querySelector('article[data-overage-status="PENDING_AUTH"]')).not.toBeNull()
  })

  it('shows the receipt the server recorded', async () => {
    await rejectWith(async () => Response.json({ receiptRef: 'RCP-A5180001', actedAt: '2026-12-26T04:00:00Z' }))
    expect(host.querySelector('[data-section="overage-receipt"]')?.textContent).toContain('RCP-A5180001')
  })
})
