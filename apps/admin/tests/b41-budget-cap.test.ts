// Batch 41: saving only the low-balance line saves no monthly cap the person did not set.
import { describe, expect, it } from 'vitest'
import { validateBudgetFormInput } from '@/app/wallet/budget-invoice/wallet-budget-invoice-model'

const input = {
  canManage: true,
  currency: 'USD' as const,
  monthlyCapMajor: '',
  warningRatioInput: '80',
  lowBalanceThresholdMajor: '20',
  hardStopOnCap: true,
  zeroBalanceToastEnabled: true,
  zeroBalanceInboxEnabled: true,
}

describe('b41: monthly cap left empty', () => {
  it('is no cap when none was saved, and still required to change a saved one', () => {
    expect(validateBudgetFormInput({ ...input, capOptional: true })).toMatchObject({ ok: true, monthlyCapMinor: 0n, lowBalanceThresholdMinor: 2000n })
    expect(validateBudgetFormInput(input)).toMatchObject({ ok: false, errors: { monthlyCap: 'CAP_EMPTY' } })
    expect(validateBudgetFormInput({ ...input, capOptional: true, monthlyCapMajor: '0' })).toMatchObject({ ok: false })
  })
})
