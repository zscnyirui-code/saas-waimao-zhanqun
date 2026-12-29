// @vitest-environment happy-dom
// Batch 39 review: the server accepts a first transfer while the platform has no receiving account at all (locked), so
// no form may let a click get that far, nor in a currency without an account, also when it is picked by hand.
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
const posted: { currency?: string }[] = []

async function mount(element: ReturnType<typeof h>, accounts: string[]) {
  posted.length = 0
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') posted.push(JSON.parse(init.body ?? '{}'))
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

const choose = (host: Element, selector: string, value: string) =>
  act(async () => {
    const select = host.querySelector<HTMLSelectElement>(selector) as HTMLSelectElement
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
const button = (host: Element, selector: string) => host.querySelector<HTMLButtonElement>(selector)
const NONE = '平台尚未设置收款账户'

const slip = () =>
  h(TransferSlipWorkbench, { locale: 'zh-CN', accountSummary: { workspaceShortRef: 'ORG-1', accountShortRef: 'ACT-1', actorRole: 'owner' } } as never)
const topup = () => h(WalletTopupWorkbench, { locale: 'zh-CN' } as never)

describe.each([
  ['transfer-slip drawer', slip, 'open-transfer-slip-dialog', 'submit-transfer-slip'],
  ['top-up dialog', topup, 'open-bank-transfer', 'submit-bank-transfer'],
])('%s before the wallet exists', (_name, element, open, submit) => {
  it('cannot submit while the platform has no receiving account, also after picking by hand', async () => {
    const host = await mount(element() as never, [])
    await click(host, `[data-action="${open}"]`)
    await choose(host, 'select[data-wallet-currency-choice]', 'CNY')
    expect(button(host, `[data-action="${submit}"]`)?.disabled).toBe(true)
    expect(host.querySelector('[data-bank-blocked]')?.textContent).toContain(NONE)
  })

  it('cannot submit in a currency without an account, and names the one that has it', async () => {
    const host = await mount(element() as never, ['USD'])
    await click(host, `[data-action="${open}"]`)
    expect(button(host, `[data-action="${submit}"]`)?.disabled).toBe(false)
    await choose(host, 'select[data-wallet-currency-choice]', 'CNY')
    expect(button(host, `[data-action="${submit}"]`)?.disabled).toBe(true)
    expect(host.querySelector('[data-bank-blocked]')?.textContent).toContain('USD')
    await choose(host, 'select[data-wallet-currency-choice]', 'USD')
    expect(button(host, `[data-action="${submit}"]`)?.disabled).toBe(false)
  })
})

describe('first-fund and wallet transfer pages before the wallet exists', () => {
  it('first-fund neither locks a currency nor submits a transfer that cannot be paid', async () => {
    const host = await mount(h(OnboardingFirstFundWorkbench, { locale: 'zh-CN', initialCurrency: 'CNY', currencyOptions: options([]) } as never) as never, [])
    expect(button(host, '[data-currency-action="open-lock-confirm"]')?.disabled).toBe(true)
    expect(button(host, '[data-transfer-action="submit"]')?.disabled).toBe(true)
    expect(host.querySelector('[data-bank-blocked]')?.textContent).toContain(NONE)
  })

  it('the transfer page cannot submit either', async () => {
    const host = await mount(h(WalletGovernancePanel, { locale: 'zh-CN', walletCurrency: null, currencyOptions: options(['USD']) } as never) as never, [])
    await choose(host, 'select[name="settlementCurrency"]', 'CNY')
    expect(button(host, '[data-action="submit-transfer-slip"]')?.disabled).toBe(true)
    expect(host.querySelector('[data-bank-blocked]')?.textContent).toContain('USD')
    await choose(host, 'select[name="settlementCurrency"]', 'USD')
    expect(button(host, '[data-action="submit-transfer-slip"]')?.disabled).toBe(false)
  })
})
