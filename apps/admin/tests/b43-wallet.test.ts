// @vitest-environment happy-dom
// Batch 43 wallet: after the first slip the page says it is being checked; the refund confirmation takes focus and gives it
// back, also after the second step; the refunds page is not called a sample.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from '@/app/wallet/refund-invoice-sample/messages.en.json'
import zh from '@/app/wallet/refund-invoice-sample/messages.zh-CN.json'
import { WalletRefundInvoiceWorkbench } from '@/app/wallet/refund-invoice-sample/wallet-refund-invoice-workbench'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

async function mount(element: ReactNode): Promise<void> {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(element))
}

const one = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T & HTMLElement>(selector) as T & HTMLElement
const click = (selector: string) => act(async () => one(selector).click())

function type(name: string, value: string): void {
  const input = one<HTMLInputElement>(`input[name="${name}"]`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.unstubAllGlobals()
})

describe('b43 wallet', () => {
  it.each([
    ['en', 'being checked', 'no wallet yet'],
    ['zh-CN', '正在核对', '还没有钱包'],
  ] as const)('says the first slip is being checked (%s)', async (locale, checking, none) => {
    await mount(h(WalletGovernancePanel, { locale, walletCurrency: null, onSubmitTransferSlip: () => {} }))
    const select = one<HTMLSelectElement>('select[name="settlementCurrency"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, 'USD')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(host.textContent).toContain(none)
    const file = one<HTMLInputElement>('input[name="slipFile"]')
    Object.defineProperty(file, 'files', { value: [new File(['%PDF-1.7 slip'], 'wire.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => {
      type('transferAmountYuan', '50.00')
      type('payerAccountName', 'QA Payer')
      type('remittanceRef', 'B43-1')
      file.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => one('form[data-form="transfer-slip"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.textContent).toContain(checking)
    })
    expect(host.textContent).not.toContain(none)
  })

  it('moves focus into the refund confirmation and back, through the second step', async () => {
    await mount(
      h(WalletRefundInvoiceWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          serviceConnected: true,
          stepUpRequired: true,
          refundQuote: {
            refundableTopupDisplay: 'USD 10.00',
            channelFeeDeductionDisplay: 'USD 0.00',
            nonRefundableGrantDisplay: 'USD 0.00',
            estimatedNetRefundDisplay: 'USD 10.00',
            originalChannelDisplay: 'Bank transfer',
          },
        },
      }),
    )
    const opener = one<HTMLButtonElement>('[data-action="open-refund-dialog"]')
    const openAndCheck = async () => {
      opener.focus()
      await click('[data-action="open-refund-dialog"]')
      const dialog = one<HTMLDialogElement>('dialog#wallet-refund-confirm-dialog')
      expect(dialog.open).toBe(true)
      expect(host.querySelector(`[id="${dialog.getAttribute('aria-labelledby')}"]`)?.textContent).toBeTruthy()
      expect((document.activeElement as HTMLElement).dataset.action).toBe('cancel-refund-dialog')
      return dialog
    }
    await openAndCheck()
    await click('[data-action="cancel-refund-dialog"]')
    expect(document.activeElement).toBe(opener)

    await openAndCheck()
    await click('[data-action="confirm-submit-refund"]')
    const stepUp = [...host.querySelectorAll('dialog')].find((d) => d.querySelector('input[name="totpCode"]')) as HTMLDialogElement
    expect(stepUp.open).toBe(true)
    expect(host.querySelector(`[id="${stepUp.getAttribute('aria-labelledby')}"]`)?.textContent).toBeTruthy()
    expect(document.activeElement).toBe(stepUp.querySelector('input'))
    // Escape on the second step: back to the confirmation, and from there to the button that opened it
    await act(async () => {
      stepUp.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(one<HTMLDialogElement>('dialog#wallet-refund-confirm-dialog').open).toBe(true)
    await click('[data-action="cancel-refund-dialog"]')
    expect(document.activeElement).toBe(opener)
  })

  it('does not call the refunds page a sample', () => {
    expect(JSON.stringify(en.pageTitle + en.pageSubtitle + JSON.stringify(Object.values(en.sample)) + JSON.stringify(en.states))).not.toMatch(/sample/i)
    expect(zh.pageTitle + zh.pageSubtitle + JSON.stringify(Object.values(zh.sample)) + JSON.stringify(zh.states)).not.toContain('样票')
  })
})
