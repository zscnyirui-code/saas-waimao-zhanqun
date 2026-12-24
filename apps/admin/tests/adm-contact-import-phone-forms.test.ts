import { describe, expect, it } from 'vitest'
import { phoneCellToE164 } from '../src/lib/contact-values'

describe('phone cell forms', () => {
  it('accepts a slash, a bracketed country code and non-breaking spaces', () => {
    for (const raw of ['+49 30/901820', '(+49) 30 901820', '+49\u00a030\u00a0901820', '+49\u202f30\u202f901820']) {
      expect(phoneCellToE164(raw)).toBe('+4930901820')
    }
  })
  it('still refuses letters and a missing country code', () => {
    for (const raw of ['+49 30 901820 ext 2', '030/901820', '(030) 901820']) {
      expect(phoneCellToE164(raw)).toBeNull()
    }
  })
})
