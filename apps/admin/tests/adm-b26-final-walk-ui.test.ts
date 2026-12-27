// @vitest-environment happy-dom
// Final walk: ended sessions on the phone, the erased buyer's remaining reply hints and quote actions, and invented dates.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeWalletBudgetInvoiceSnapshot, parseWalletBudgetInvoiceApiResponse } from '@/app/wallet/budget-invoice/wallet-budget-invoice-model'
import { normalizeWalletTopupRecord, parseWalletSummaryApiResponse } from '@/app/wallet/topup/wallet-topup-model'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }))

const ID = '11111111-1111-4111-8111-111111111199'
let root: Root | null = null
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
async function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(node))
  await settle()
  await settle()
  return host
}
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click())
  await settle()
  await settle()
}

describe.each([
  ['en', 'Your session has expired', "The buyer's data has been erased", /price|lead time/i],
  ['zh-CN', '登录已失效', '买家的数据已删除', /价格|交期/],
] as const)('%s', (locale, expired, erased, hint) => {
  it.each([
    ['list', () => h(MobileInquiriesLive, { locale, autoLoad: true })],
    ['detail', () => h(MobileInquiryDetail, { inquiryId: ID, locale })],
  ])('phone %s says the session ended and links to sign-in', async (_name, screen) => {
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 401 }))
    const host = await mount(screen())
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(expired)
    expect(host.querySelector('a[href="/login"]')).not.toBeNull()
  })

  it('desktop conversation and reply sheet treat an erased buyer like the studio', async () => {
    const item = { id: ID, status: 'NEW', channel: 'WEB_FORM', messagePreview: '[erased]', receivedAtIso: '2026-12-15T09:00:00.000Z', buyerErased: true }
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes(ID) ? Response.json({ inquiry: item, draft: null, outboundMessages: [] }) : Response.json({ items: [item] }),
    )
    const host = await mount(h(SalesInquiriesDesktop, { locale, escalationHref: '/e', escalationLabel: 'E', liveEnabled: true, autoLoad: true }))
    expect(host.textContent).toContain(erased)
    expect(host.textContent).not.toMatch(hint)
    await click('[data-action="open-inquiry-studio"]')
    const sheet = document.querySelector('[data-inquiry-followup-footer]')?.parentElement
    expect(sheet?.textContent).not.toMatch(hint)
    expect(document.querySelector('[data-inquiry-followup-action="create-quote"]')).toBeNull()
    expect(document.querySelector('[data-inquiry-quote-link]')).toBeNull()
  })
})

describe('no invented dates', () => {
  const invented = /2026-12-16/
  it('budget alerts show the stored time or none', () => {
    const never = normalizeWalletBudgetInvoiceSnapshot({
      apiConnected: true,
      availableBalanceMinor: 0n,
      monthUsedMinor: 0n,
      inAppMessages: [{ id: 'm1', kind: 'zero_balance', createdAt: '' }],
    })
    const auto = normalizeWalletBudgetInvoiceSnapshot({ apiConnected: true, availableBalanceMinor: 0n, monthUsedMinor: 0n })
    const parsed = parseWalletBudgetInvoiceApiResponse({ inAppMessages: [{ id: 'm1' }] })
    for (const snapshot of [never, auto, parsed]) {
      expect(snapshot?.inAppMessages.length).toBeGreaterThan(0)
      expect(snapshot?.inAppMessages.map((m) => m.createdAt)).toEqual(snapshot?.inAppMessages.map(() => ''))
    }
  })

  it('top-up records show the stored time or none', () => {
    expect(normalizeWalletTopupRecord({ id: 'r1', method: 'online_qr', amountMinor: 1n, createdAt: '' } as never).createdAt).not.toMatch(invented)
    const parsed = parseWalletSummaryApiResponse({ balanceMicros: '0', records: [{ id: 'r1' }] })
    expect(parsed?.records.map((r) => r.createdAt)).toEqual([''])
  })
})
