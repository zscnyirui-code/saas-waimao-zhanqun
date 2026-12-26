// The platform console shows a VND wallet balance as stored, not divided by 100.
import { describe, expect, it } from 'vitest'
import { formatWalletMinorBalance } from '../src/app/tenant-directory/tenant-directory-model'

describe('ops wallet balance in zero-decimal currencies', () => {
  it('keeps VND and JPY whole and two-decimal currencies unchanged', () => {
    expect(formatWalletMinorBalance(500000n, 'VND')).toBe('VND 500,000')
    expect(formatWalletMinorBalance(-1200n, 'JPY')).toBe('-JPY 1,200')
    expect(formatWalletMinorBalance(4582050n, 'MYR')).toBe('MYR 45,820.50')
  })
})
