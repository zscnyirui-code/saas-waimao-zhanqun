// @vitest-environment happy-dom
// Batch 40: before a wallet exists no page shows a currency sign for money the workspace does not have, the transfer
// page says when no currency can be used and offers VND like the others.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { OnboardingFirstFundWorkbench } from '@/app/onboarding/first-fund/first-fund-workbench'
import { WalletTopupWorkbench } from '@/app/wallet/topup/wallet-topup-workbench'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'
import { TransferSlipWorkbench } from '@/app/wallet/transfer-slip/transfer-slip-workbench'

const CODES = ['USD', 'CNY', 'MYR', 'SGD', 'VND']
/** what the server lists before the wallet exists: priced everywhere, a bank account only in `accounts` */
const options = (accounts: string[]) =>
  CODES.map((code) => ({ code, receivable: accounts.includes(code), priced: true, bankBlocked: !accounts.includes(code) }))

const summary = { walletOpened: false, currency: null, availableMicros: null, bankAccountConfigured: false }

let root: Root | null = null

async function mount(element: ReturnType<typeof h>, accounts: string[]) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (String(url).includes('/first-fund')) return Response.json({}, { status: 404 })
    if (String(url).includes('/currency-options')) return Response.json({ walletOpened: false, currencyOptions: options(accounts) })
    return Response.json(String(url).includes('/summary') ? summary : { items: [] })
  })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(element))
  await act(async () => new Promise((done) => setTimeout(done, 20)))
  return host
}
const click = (host: Element, selector: string) => act(async () => (host.querySelector(selector) as HTMLElement).click())

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const signs = /¥|\b(CNY|USD|MYR|SGD|VND)\s?\d/
const nothingUsable = () => options([]).map((o) => ({ ...o, priced: false }))
const metric = (host: Element, selector: string) => host.querySelector(selector)?.textContent ?? ''

describe('batch 40 wallet pages before a wallet exists', () => {
  it('the transfer page advises and lists VND like the other three', async () => {
    const host = await mount(h(WalletGovernancePanel, { locale: 'zh-CN', walletCurrency: null, currencyOptions: nothingUsable() } as never) as never, [])
    expect(host.textContent).toContain('没有既能收款又能使用的币种')
    expect([...(host.querySelector<HTMLSelectElement>('select[name="settlementCurrency"]')?.options ?? [])].map((o) => o.value)).toContain('VND')
  })

  it('first-fund shows no currency sign before one is chosen', async () => {
    const host = await mount(
      h(OnboardingFirstFundWorkbench, { locale: 'zh-CN', initialCurrency: 'CNY', currencyOptions: nothingUsable(), undecided: true } as never) as never,
      [],
    )
    expect(metric(host, '[data-available-balance-minor]')).toBe('0.00')
    expect(host.querySelector('[data-currency-lock-warning]')?.textContent).not.toMatch(signs)
    expect(host.querySelector('[data-transfer-input="amount"]')?.closest('form')?.textContent).not.toMatch(signs)
  })

  it('the top-up page and its dialog show none either', async () => {
    const host = await mount(h(WalletTopupWorkbench, { locale: 'zh-CN' } as never) as never, [])
    expect(metric(host, '[data-wallet-metric="available-balance"]')).toBe('0.00')
    await click(host, '[data-action="open-bank-transfer"]')
    expect(host.querySelector('[data-topup-form="bank_transfer"]')?.textContent).not.toMatch(/¥|\(CNY\)/)
    expect(host.querySelector('[data-tier-minor]')).toBeNull()
  })
})
