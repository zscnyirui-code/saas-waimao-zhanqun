// @vitest-environment happy-dom
// The wallet page shows refund requests with the forms only for those who may decide, and says who may do the rest.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PriceListPanel } from '@/app/wallet-metering/price-list-panel'
import { ReceivingAccountPanel } from '@/app/wallet-metering/receiving-account-panel'
import { RefundRequestPanel } from '@/app/wallet-metering/refund-request-panel'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

// the code input starts short timers on mount; a page left mounted lets them fire after this file's browser is gone
const roots: Root[] = []
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
})

const calls: { url: string; body: unknown }[] = []
async function render(element: ReturnType<typeof createElement>, body: unknown): Promise<HTMLElement> {
  calls.length = 0
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json(body)
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  roots.push(root)
  await act(async () => root.render(element))
  await act(async () => {})
  return host
}

const request = {
  refundRef: 'a'.repeat(32),
  tenantId: 't-1',
  tenantName: 'Acme',
  tenantLegalName: 'Acme',
  currency: 'USD',
  status: 'REQUESTED',
  requestedMicros: '100000000',
  refundableMicros: '80000000',
  reason: 'closing',
  requestedBy: 'Aisha',
  createdAt: '2026-01-01T00:00:00.000Z',
  decidedBy: null,
  decisionNote: null,
  feeMinor: null,
  payoutMinor: null,
  route: null,
  reference: null,
  topups: [],
}

describe('wallet page: refunds and who may do what', () => {
  it('gives finance the decision forms and sends the capped amount', async () => {
    const host = await render(createElement(RefundRequestPanel, { locale: 'en' }), { canWrite: true, requests: [request] })
    expect(host.textContent).toContain('Aisha')
    expect(host.textContent).toContain('USD 80.00')
    const form = host.querySelector<HTMLFormElement>('[data-refund-form="approve"]')
    expect(form?.querySelector<HTMLInputElement>('input[name="amount"]')?.value).toMatch(/^80(\.00)?$/)
    const reason = form?.querySelector<HTMLInputElement>('input[name="reason"]')
    if (reason) reason.value = 'checked'
    await act(async () => form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(calls.find((c) => c.body)).toMatchObject({
      url: `/api/ops/wallet-metering/refunds/${'a'.repeat(32)}/decide`,
      body: { tenantId: 't-1', decision: 'APPROVE', amountMinor: '8000', feeMinor: '0', route: 'ORIGINAL_BANK_ACCOUNT' },
    })
  })

  it('shows others the request without forms, in Chinese too', async () => {
    const host = await render(createElement(RefundRequestPanel, { locale: 'zh-CN' }), { canWrite: false, requests: [request] })
    expect(host.querySelector('form')).toBeNull()
    expect(host.textContent).toContain('这份申请由财务或平台管理员处理。')
  })

  it('offers to put the money back on an approved or paid request', async () => {
    const paid = { ...request, status: 'PAID', refundableMicros: null, payoutMinor: '8000', feeMinor: '0', reference: 'OUT-1' }
    const host = await render(createElement(RefundRequestPanel, { locale: 'en' }), { canWrite: true, requests: [paid] })
    const form = host.querySelector<HTMLFormElement>('[data-refund-form="failed"]')
    const reason = form?.querySelector<HTMLInputElement>('input[name="returnReason"]')
    if (reason) reason.value = 'returned by the bank'
    await act(async () => form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(calls.find((c) => c.body)).toMatchObject({
      url: `/api/ops/wallet-metering/refunds/${'a'.repeat(32)}/failed`,
      body: { tenantId: 't-1', reason: 'returned by the bank', idempotencyKey: expect.stringMatching(/^refund-failed:/) },
    })
  })

  it('says who edits prices and receiving accounts, without asking for what would be refused', async () => {
    const prices = await render(createElement(PriceListPanel, { locale: 'en' }), { canWrite: false, lists: [], models: [], rates: [] })
    expect(prices.querySelector('[data-price-who-edits]')?.textContent).toContain('A platform administrator or Operations')
    const account = await render(createElement(ReceivingAccountPanel, { locale: 'en', canManage: false }), {})
    expect(account.textContent).toContain('Only a platform administrator')
    expect(calls).toEqual([])
  })
})
