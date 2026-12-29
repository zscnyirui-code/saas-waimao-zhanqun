// Batch 46: the Arabic confirmation of an inquiry isolates the company name, so "Co., Ltd." stays whole.
import { describe, expect, it } from 'vitest'
import { receiptWording } from '../src/inquiry-receipt.ts'

describe('inquiry confirmation wording', () => {
  it('isolates the company name in Arabic only', () => {
    expect(
      receiptWording('ar')
        .join('\n')
        .match(/\u2068\{\{company\}\}\u2069/g),
    ).toHaveLength(3)
    expect(receiptWording('en').join('\n')).not.toMatch(/[\u2068\u2069]/)
  })
})
