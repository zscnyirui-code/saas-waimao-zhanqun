// @vitest-environment happy-dom
// R-046 on the wallet page: a role is offered only the kinds of adjustment it may make, with a note instead of the others.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/wallet-metering/messages.en.json'
import { PriceListPanel } from '@/app/wallet-metering/price-list-panel'
import { WalletMeteringWorkbench } from '@/app/wallet-metering/wallet-metering-workbench'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

// the code input starts short timers on mount; a page left mounted lets them fire after this file's browser is gone
const roots: Root[] = []
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
})

async function render(element: ReturnType<typeof createElement>, body: unknown): Promise<HTMLElement> {
  vi.stubGlobal('fetch', async () => Response.json(body))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  roots.push(root)
  await act(async () => root.render(element))
  await act(async () => {})
  return host
}
const offered = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLInputElement>('input[name="actionType"]'), (input) => input.value)
const request = (reviewId: string, actionType: string, initiatorStaffId: string) => ({
  reviewId,
  actionType,
  tenantId: 't-1',
  tenantName: 'Acme',
  currency: 'USD',
  amountMinor: actionType === 'FREE_QUOTA_CAP_ADJUST' ? null : '100',
  quotaCapUnits: actionType === 'FREE_QUOTA_CAP_ADJUST' ? '9' : null,
  initiatorStaffId,
  initiatorLabel: 'someone',
  reason: 'why',
  requestedAt: '2026-01-01T00:00:00.000Z',
})
const workbench = (role: string, adjustActions: string[], extra: Record<string, unknown> = {}, locale = 'en') =>
  render(createElement(WalletMeteringWorkbench, { locale, currentStaffId: 'me', currentStaffRole: role, liveData: true }), {
    canWrite: true,
    adjustActions,
    providerConnected: true,
    tenants: [{ tenantId: 't-1', tenantName: 'Acme', currency: 'USD', balanceMinor: '0', compensationBalanceMinor: '0', freeQuotaCapUnits: '0' }],
    ledgerEntries: [],
    pendingReviews: [],
    reconciliationItems: [],
    monthlyFeeLedger: [],
    ...extra,
  })

describe('wallet page by staff role', () => {
  it('lets finance adjust money and tells operations that finance does', async () => {
    const finance = await workbench('FINANCE_OPS', ['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT'])
    expect(offered(finance)).toEqual(['MANUAL_CREDIT', 'REVERSAL', 'COMPENSATION_GRANT'])
    expect(finance.querySelector('[data-readonly-guard]')).toBeNull()
    const operations = await workbench('OPERATIONS', ['COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'])
    expect(offered(operations)).toEqual(['COMPENSATION_GRANT', 'FREE_QUOTA_CAP_ADJUST'])
    expect(operations.querySelector<HTMLInputElement>('input[name="actionType"]:checked')?.value).toBe('COMPENSATION_GRANT')
    expect(operations.textContent).toContain(en.wallet.financeOnlyNote)
  })

  it('names who can decide each waiting request, and who to add when nobody else can', async () => {
    const pendingReviews = [request('r-cap', 'FREE_QUOTA_CAP_ADJUST', 'other'), request('r-mine', 'MANUAL_CREDIT', 'me')]
    // the page shows short references, so a card is picked by its place: the cap change first, my own request second
    const note = (host: HTMLElement, id: string) => host.querySelectorAll('[data-pending-wallet-review]')[id === 'r-cap' ? 0 : 1]?.textContent ?? ''
    const finance = await workbench('FINANCE_OPS', ['MANUAL_CREDIT'], { pendingReviews, peerStaffRoles: ['PLATFORM_ADMIN'] })
    expect(note(finance, 'r-cap')).toContain('Only a platform administrator or Operations decides this request.')
    expect(note(finance, 'r-mine')).toContain('Another person approves it: a platform administrator or Finance.')
    expect(note(finance, 'r-mine')).not.toContain('Staff & Access')
    const alone = await workbench('FINANCE_OPS', ['MANUAL_CREDIT'], { pendingReviews, peerStaffRoles: ['OPERATIONS'] })
    expect(note(alone, 'r-mine')).toContain('No one else has such a role yet: add a platform administrator or Finance under Staff & Access.')
    const zh = await workbench('FINANCE_OPS', ['MANUAL_CREDIT'], { pendingReviews, peerStaffRoles: [] }, 'zh-CN')
    expect(note(zh, 'r-cap')).toContain('这条申请只能由平台管理员或运营办理。')
    expect(note(zh, 'r-mine')).toContain('须由另一位平台管理员或财务复核。')
    expect(note(zh, 'r-mine')).toContain('目前没有这样的第二个人：请在“员工与权限”添加平台管理员或财务。')
  })

  it('shows no publish button to a role that may not publish', async () => {
    const draft = { id: 'd', version: 2, status: 'DRAFT', markupBps: 3000, effectiveFrom: null, publishedBy: null, note: 'n', inEffect: false, items: [] }
    const host = await render(createElement(PriceListPanel, { locale: 'en' }), {
      canWrite: true,
      canPublish: false,
      lists: [draft],
      models: [],
      rates: [],
    })
    expect(host.textContent).toContain('A platform administrator publishes this draft.')
    expect(Array.from(host.querySelectorAll('button'), (b) => b.textContent)).not.toContain('Publish version')
  })
})
