// @vitest-environment happy-dom
// Batch 39: a workspace without a wallet fixes its currency with its first transfer or payment. /wallet/topup and the
// transfer-slip drawer must say so before the click, offer only a payable and usable currency as selected, and show both.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { WalletTopupWorkbench } from '@/app/wallet/topup/wallet-topup-workbench'
import { TransferSlipWorkbench } from '@/app/wallet/transfer-slip/transfer-slip-workbench'

const CODES = ['USD', 'CNY', 'MYR', 'SGD', 'VND']
const options = (usable: string[]) => CODES.map((code) => ({ code, receivable: usable.includes(code), priced: usable.includes(code) }))

/** what GET /api/wallet/summary answers before the wallet exists */
const summary = {
  walletOpened: false,
  currency: null,
  availableMicros: null,
  bankAccountConfigured: true,
  beneficiaryName: 'P',
  beneficiaryBank: 'B',
  beneficiaryAccount: '12345678',
  beneficiaryCurrency: 'USD',
}

let root: Root | null = null
const posted: { currency?: string }[] = []

async function mount(element: ReturnType<typeof h>, usable: string[]) {
  posted.length = 0
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') posted.push(JSON.parse(init.body ?? '{}'))
    if (String(url).includes('/currency-options')) return Response.json({ walletOpened: false, currencyOptions: options(usable) })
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

const slip = () =>
  h(TransferSlipWorkbench, { locale: 'zh-CN', accountSummary: { workspaceShortRef: 'ORG-1', accountShortRef: 'ACT-1', actorRole: 'owner' } } as never)
const topup = () => h(WalletTopupWorkbench, { locale: 'zh-CN' } as never)

describe.each([
  ['transfer-slip drawer', slip, 'open-transfer-slip-dialog', 'submit-transfer-slip'],
  ['top-up dialog', topup, 'open-bank-transfer', 'submit-bank-transfer'],
])('%s before the wallet exists', (_name, element, open, submit) => {
  it('preselects the currency that can be paid and used, and says it cannot be changed', async () => {
    const host = await mount(element() as never, ['USD'])
    await click(host, `[data-action="${open}"]`)
    const select = host.querySelector<HTMLSelectElement>('select[data-wallet-currency-choice]')
    expect(select?.value).toBe('USD')
    expect([...(select?.options ?? [])].find((o) => o.value === 'CNY')?.textContent).toContain('暂无收款账户')
    expect(host.textContent).toContain('之后不能更改')
    expect(host.querySelector<HTMLButtonElement>(`[data-action="${submit}"]`)?.disabled).toBe(false)
  })

  it('selects nothing and cannot submit when no currency is available, and says why', async () => {
    const host = await mount(element() as never, [])
    await click(host, `[data-action="${open}"]`)
    expect(host.querySelector<HTMLSelectElement>('select[data-wallet-currency-choice]')?.value).toBe('')
    expect(host.textContent).toContain('没有既能收款又能使用的币种')
    expect(host.querySelector<HTMLButtonElement>(`[data-action="${submit}"]`)?.disabled).toBe(true)
    expect(posted).toEqual([])
  })
})
