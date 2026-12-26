// @vitest-environment happy-dom
// E3-09: the amount on the slip form follows the currency's own decimals, both as prefilled and as sent.
import { describe, expect, it } from 'vitest'
import { buildSlipUploadScript } from '../src/buyer-quote-slip-upload.ts'

function open(currency: string, amountMinor: string) {
  const sent: FormData[] = []
  const card = document.createElement('div')
  const declare = new Function('document', 'fetch', 'FormData', `${buildSlipUploadScript('en')}\nreturn btSlipUpload`)
  const fetchStub = (_url: string, init: { body: FormData }) => {
    sent.push(init.body)
    return Promise.resolve({ status: 202 })
  }
  declare(document, fetchStub, FormData)(card, { id: 'pr-1', currency, amountMinor }, 'token', '/upload')
  const amount = card.querySelector<HTMLInputElement>('input[name="amount"]') as HTMLInputElement
  const file = card.querySelector<HTMLInputElement>('input[name="slip"]') as HTMLInputElement
  Object.defineProperty(file, 'files', { value: [new File(['%PDF-'], 'slip.pdf', { type: 'application/pdf' })] })
  const submit = (typed?: string) => {
    if (typed !== undefined) amount.value = typed
    card.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    return sent.at(-1)?.get('amountMinor')
  }
  return { prefilled: amount.value, submit }
}

describe('bank slip form amounts', () => {
  it.each([
    ['USD', '100000', '1000.00', '12.5', '1250'],
    ['VND', '2500000', '2500000', '2400000', '2400000'],
    ['KWD', '100000', '100.000', '100.00', '100000'],
  ])('%s: prefills with its decimals and sends minor units', (currency, minor, prefilled, typed, sent) => {
    expect(open(currency, minor).prefilled).toBe(prefilled)
    expect(open(currency, minor).submit()).toBe(minor)
    expect(open(currency, minor).submit(typed)).toBe(sent)
  })
})
