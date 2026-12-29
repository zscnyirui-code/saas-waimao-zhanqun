// @vitest-environment happy-dom
// The slip amount takes the grouped form buyers copy from the page, and refuses what could mean two amounts.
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

describe('grouped slip amounts', () => {
  it.each([
    ['USD', '12,500.00', '1250000'],
    ['USD', '12500', '1250000'],
    ['USD', '1,234,567.5', '123456750'],
    ['JPY', '12,500', '12500'],
    ['KWD', '12,500.000', '12500000'],
    ['KWD', '12500', '12500000'],
    ['KWD', '12.500', '12500'],
  ])('%s %s is sent as %s', (currency, typed, minor) => {
    expect(open(currency, '100').submit(typed)).toBe(minor)
  })

  it.each([
    ['USD', '12.500,00'],
    ['USD', '12,5'],
    ['USD', '1,25,000'],
    ['USD', '12 500'],
    ['USD', '12,500.000'],
    ['JPY', '12,500.00'],
    ['USD', '0,500'],
    ['KWD', '12,500'],
    ['KWD', '1,234,500'],
  ])('%s %s is refused and nothing is sent', (currency, typed) => {
    expect(open(currency, '100').submit(typed)).toBeUndefined()
  })
})
