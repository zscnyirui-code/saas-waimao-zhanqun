// A VND wallet on the bank transfer slip page: the currency stays VND and the typed amount is the stored amount.
import { describe, expect, it } from 'vitest'
import en from '../src/app/wallet/transfer-slip/messages.en.json'
import zh from '../src/app/wallet/transfer-slip/messages.zh-CN.json'
import * as model from '../src/app/wallet/transfer-slip/transfer-slip-model'

const file = { name: 'slip.pdf', size: 1000, type: 'application/pdf' }
const draft = { payerAccountName: 'Acme Trading', slipReferenceNo: 'BANK-0001', voucherFile: file }

describe('transfer slip page with a zero-decimal wallet', () => {
  it('reads the VND wallet summary as VND and shows the stored amount', () => {
    const summary = model.resolveWalletSummaryFromHttp(200, {
      currency: 'VND',
      availableMinor: '500000',
      frozenMinor: '0',
      monthlyUsedMinor: '0',
      actorRole: 'owner',
    })
    expect(summary).toMatchObject({ status: 'ready', currency: 'VND' })
    expect(model.formatMinorUnitsBigInt(500000n, 'VND', 'en')).toBe('VND 500,000')
    expect(model.formatScaledMinorBigInt(2500n, 'VND', 'en', 4)).toBe('VND 25.00')
  })

  it('submits what was typed, without a factor 100, and offers VND', () => {
    const result = model.validateTransferSlipDraft({ ...draft, amountMajor: '500000', currency: 'VND' })
    expect(result).toMatchObject({ ok: true, payload: { currency: 'VND', amountMinorString: '500000' } })
    expect(model.validateTransferSlipDraft({ ...draft, amountMajor: '500000.5', currency: 'VND' })).toMatchObject({
      ok: false,
      fieldErrors: { amountMajor: 'AMOUNT_TOO_MANY_DECIMALS' },
    })
    expect(model.validateTransferSlipDraft({ ...draft, amountMajor: '12.50', currency: 'USD' })).toMatchObject({
      ok: true,
      payload: { amountMinorString: '1250' },
    })
    expect(model.SUPPORTED_WALLET_CURRENCIES).toContain('VND')
    for (const copy of [en, zh]) expect(JSON.stringify(copy)).toContain('(VND)')
  })
})
