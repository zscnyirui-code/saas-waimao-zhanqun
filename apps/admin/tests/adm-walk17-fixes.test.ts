// @vitest-environment happy-dom
// Found in the batch 17 walk: approval amounts in currencies without decimals, hold buttons offered to an admin,
// and no manual inquiry entry on a phone.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WalletBudgetOverrunWorkbench } from '@/app/wallet/budget-overrun/wallet-budget-overrun-workbench'
import { WalletRefundDisputeWorkbench } from '@/app/wallet/refund-dispute/wallet-refund-dispute-workbench'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/' }))
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const HOLD = {
  holdId: 'HLD-AAAA1111',
  displayHoldRef: 'HLD-AAAA1111',
  taskName: 'Translation',
  taskRef: 'TSK-1',
  categoryKey: 'siteSupport',
  currency: 'USD',
  originalEstimateCents: 500n,
  cap150Cents: 750n,
  actualSpentCents: null,
  reservedMinor: 500n,
  requestedNewCapCents: 900n,
  multiplierLabel: '1.5x',
  exceeds150x: false,
  status: 'active',
} as const
const DISPUTE = {
  overageHolds: [{ id: 'HLD-AAAA1111', taskTitle: 'Translation', approvedBudgetMinor: 500n, requestedTotalMinor: 900n, status: 'PENDING_AUTH' as const }],
}
const SENTENCE = { en: 'Only the owner or finance can decide this.', 'zh-CN': '仅所有者或财务可以决定。' } as const

const overrun = (locale: 'en' | 'zh-CN', canDecide: boolean) =>
  h(WalletBudgetOverrunWorkbench, { locale, canDecide, initialHolds: [HOLD], showAutoTopup: false, showEstimatePreview: false })
const dispute = (locale: 'en' | 'zh-CN', canDecide: boolean) =>
  h(WalletRefundDisputeWorkbench, { locale, canDecide, autoFetch: false, initialSnapshot: DISPUTE })
const dom = (html: string) => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

describe('hold decisions for an admin', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    it(`budget overrun is read only and says who decides (${locale})`, () => {
      const admin = dom(renderToStaticMarkup(overrun(locale, false)))
      expect(admin.querySelector<HTMLButtonElement>('[data-action="stop-hold"]')?.disabled).toBe(true)
      expect(admin.querySelector<HTMLButtonElement>('[data-action="open-approve-hold"]')?.disabled).toBe(true)
      expect(admin.textContent).toContain(SENTENCE[locale])
      const owner = dom(renderToStaticMarkup(overrun(locale, true)))
      expect(owner.querySelector<HTMLButtonElement>('[data-action="stop-hold"]')?.disabled).toBe(false)
      expect(owner.textContent).not.toContain(SENTENCE[locale])
    })
    it(`refund and dispute page is read only and says who decides (${locale})`, () => {
      const admin = dom(renderToStaticMarkup(dispute(locale, false)))
      expect(admin.querySelector<HTMLButtonElement>('[data-action="open-overage-overlay"]')?.disabled).toBe(true)
      expect(admin.textContent).toContain(SENTENCE[locale])
      const owner = dom(renderToStaticMarkup(dispute(locale, true)))
      expect(owner.querySelector<HTMLButtonElement>('[data-action="open-overage-overlay"]')?.disabled).toBe(false)
      expect(owner.textContent).not.toContain(SENTENCE[locale])
    })
  }
})

describe('in the browser', () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  let root = createRoot(host)
  afterEach(async () => {
    await act(async () => root.unmount())
    root = createRoot(host)
    vi.unstubAllGlobals()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })
  const click = async (selector: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>(selector)?.click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
  }

  it('a 403 on a hold decision says who decides, not "try again"', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response('{}', { status: String(url).includes('/decision') ? 403 : 404 }))
    await act(async () => root.render(overrun('en', true)))
    await click('[data-action="stop-hold"]')
    const alerts = [...host.querySelectorAll('[role="alert"]')].map((e) => e.textContent).join(' ')
    expect(alerts).toContain(SENTENCE.en)
    expect(alerts).not.toContain('try again')
  })

  it('the phone inbox opens the manual inquiry form', async () => {
    await act(async () => root.render(h(MobileInquiriesLive, { locale: 'zh-CN' })))
    expect(host.querySelector('form[data-manual-inquiry]')).toBeNull()
    await click('[data-action="mobile-manual-inquiry"]')
    expect(host.querySelector('form[data-manual-inquiry]')).not.toBeNull()
  })
})
