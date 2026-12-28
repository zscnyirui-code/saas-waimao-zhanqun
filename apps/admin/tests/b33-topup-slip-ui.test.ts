// @vitest-environment happy-dom
// Batch 33 lane T: /wallet/transfer sends the picked slip's bytes and shows the remittance code with a copy button.

import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WalletTopupWorkbench } from '@/app/wallet/topup/wallet-topup-workbench'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'
import { resolveTransferSlipReceiptFromHttp } from '@/app/wallet/transfer-slip/transfer-slip-model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

async function mount(remittanceCode: string | null): Promise<void> {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(h(WalletGovernancePanel, { locale: 'en', walletCurrency: 'USD', liveApiEnabled: true, remittanceCode })))
}

function type(name: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('b33 /wallet/transfer', () => {
  it('shows the code finance matches by and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await mount('A1B2C3D4E5')
    expect(host.querySelector('[data-section="remittance-code"]')?.textContent).toContain('A1B2C3D4E5')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="copy-remittance-code"]')!.click())
    expect(writeText).toHaveBeenCalledWith('A1B2C3D4E5')
    expect(host.textContent).not.toContain('company name')
  })

  it('says where the code comes from before the wallet exists', async () => {
    await mount(null)
    expect(host.querySelector('[data-section="remittance-code"] a')?.getAttribute('href')).toBe('/onboarding/first-fund?from=wallet-transfer')
  })

  it('uploads the bytes of the picked slip', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)
    await mount('A1B2C3D4E5')
    const input = host.querySelector<HTMLInputElement>('input[name="slipFile"]')!
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.7 slip'], 'wire.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => {
      type('transferAmountYuan', '50.00')
      type('payerAccountName', 'QA Payer')
      type('remittanceRef', 'B33-UI-1')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('form[data-form="transfer-slip"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const sent = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)
    expect(Buffer.from(sent.fileContentBase64, 'base64').toString()).toBe('%PDF-1.7 slip')
  })

  it('the Top Up dialog uploads the bytes too', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const initialSnapshot = { apiConnected: true, pspConnected: true, role: 'owner' as const, currency: 'USD' as const, records: [] }
    await act(async () => root.render(h(WalletTopupWorkbench, { locale: 'en', initialSnapshot })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-bank-transfer"]')!.click())
    const form = host.querySelector<HTMLFormElement>('form[data-topup-form="bank_transfer"]')!
    const input = form.querySelector<HTMLInputElement>('input[name="slipFile"]')!
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.7 slip'], 'wire.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => {
      type('amountMajor', '50.00')
      type('remittanceRef', 'B33-UI-2')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    const sent = JSON.parse(fetchMock.mock.calls.at(-1)?.[1]?.body as string)
    expect(Buffer.from(sent.fileContentBase64, 'base64').toString()).toBe('%PDF-1.7 slip')
  })

  async function submit(response: Response): Promise<void> {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
    await mount('A1B2C3D4E5')
    const input = host.querySelector<HTMLInputElement>('input[name="slipFile"]')!
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.7 slip'], 'wire.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => {
      type('transferAmountYuan', '50.00')
      type('payerAccountName', 'QA Payer')
      type('remittanceRef', 'B33-UI-3')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('form[data-form="transfer-slip"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  it('does not blame the reference when the server fails', async () => {
    await submit(new Response('{}', { status: 503 }))
    const alert = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toContain('could not save')
    expect(alert).not.toContain('Remittance reference must be')
  })

  it('names a virus finding', async () => {
    await submit(new Response(JSON.stringify({ reason: 'virus_found' }), { status: 422 }))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('virus')
  })

  it('the Top Up dialog names a virus finding and a kept first slip', async () => {
    const answers = [
      new Response(JSON.stringify({ reason: 'virus_found' }), { status: 422 }),
      new Response(JSON.stringify({ slipKeptFirst: true, transfer: { transferId: 'TRF-1234ABCD' } }), { status: 200 }),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answers.shift()!),
    )
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const initialSnapshot = { apiConnected: true, pspConnected: true, role: 'owner' as const, currency: 'USD' as const, records: [] }
    await act(async () => root.render(h(WalletTopupWorkbench, { locale: 'en', initialSnapshot })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-bank-transfer"]')!.click())
    const form = host.querySelector<HTMLFormElement>('form[data-topup-form="bank_transfer"]')!
    const input = form.querySelector<HTMLInputElement>('input[name="slipFile"]')!
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.7 slip'], 'second.pdf', { type: 'application/pdf' })], configurable: true })
    await act(async () => {
      type('amountMajor', '50.00')
      type('remittanceRef', 'B33-UI-4')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const send = () =>
      act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((resolve) => setTimeout(resolve, 50))
      })
    await send()
    expect(host.textContent).toContain('virus scanner found malware')
    await send()
    expect(host.querySelector('[data-slip-kept-first]')).not.toBeNull()
    expect(host.querySelector('[data-slip-kept-first]')!.closest('dl')!.textContent).not.toContain('second.pdf')
  })

  it('/wallet/transfer-slip reads the new answers', () => {
    const submitted = { slipReferenceNo: 'R-1', normalizedSlipRef: 'R-1', currency: 'USD', amountMinor: 7000n } as never
    expect(resolveTransferSlipReceiptFromHttp(422, { reason: 'virus_found' }, submitted)).toEqual({ ok: false, reason: 'VIRUS_FOUND' })
    expect(resolveTransferSlipReceiptFromHttp(400, {}, submitted)).toEqual({ ok: false, reason: 'FILE_REFUSED' })
    expect(resolveTransferSlipReceiptFromHttp(200, { status: 'duplicate', amountDiffers: true, slipKeptFirst: true }, submitted)).toMatchObject({
      receipt: { state: 'duplicate', amountDiffers: true, slipKeptFirst: true },
    })
  })
})
