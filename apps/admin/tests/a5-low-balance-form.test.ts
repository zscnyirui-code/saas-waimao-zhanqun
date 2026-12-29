// @vitest-environment happy-dom
// Batch 47: the budget form sends the low-balance line only when the merchant changed it. Sending the shown value back
// would record it as a choice (and a shown 0 would then block the default for good).
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { WalletBudgetInvoiceWorkbench } from '@/app/wallet/budget-invoice/wallet-budget-invoice-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

const snapshot = {
  apiConnected: true,
  pspConnected: false,
  role: 'owner',
  currency: 'USD',
  availableBalanceMinor: 850n,
  monthUsedMinor: 0n,
  budget: { monthlyCapMinor: 10000n, warningRatioPct: 80, lowBalanceThresholdMinor: 0n, hardStopOnCap: true },
} as const

describe('the budget form and the low-balance line', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  afterAll(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it('leaves the line out unless the merchant changed it', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const sent: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') sent.push(JSON.parse(String(init.body)))
      return new Response('{}', { status: 500 })
    })
    await act(async () => {
      // biome-ignore-start lint/correctness/noChildrenProp: createElement's types require the providers' children prop
      root.render(
        h(NextIntlClientProvider, {
          locale: 'en',
          messages: MESSAGES.en,
          timeZone: 'UTC',
          children: h(ToastProvider, { locale: 'en', children: h(WalletBudgetInvoiceWorkbench, { locale: 'en', initialSnapshot: snapshot as never }) }),
        }),
      )
      // biome-ignore-end lint/correctness/noChildrenProp: createElement's types require the providers' children prop
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-budget-dialog"]')?.click())
    const form = host.querySelector<HTMLFormElement>('form[data-form="budget"]')
    const line = form?.querySelector<HTMLInputElement>('input[name="lowBalanceThresholdMajor"]')
    const submit = () => act(async () => void form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

    await submit()
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toHaveProperty('lowBalanceThresholdMinor')

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(line, '5')
      line?.dispatchEvent(new Event('input', { bubbles: true }))
      line?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await submit()
    expect(sent[1]).toMatchObject({ lowBalanceThresholdMinor: '500' })
  })
})
