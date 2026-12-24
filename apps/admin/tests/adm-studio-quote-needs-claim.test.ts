// Create Quote on an inquiry that is not mine: the studio says why, not "check your connection".
import { describe, expect, it } from 'vitest'
import { quoteRefusalReason } from '@/app/inquiries/studio/inquiry-studio-model'

describe('quote refusal in the inquiry studio', () => {
  it('names the reason of a 403 on an inquiry that is not mine', () => {
    expect(quoteRefusalReason(403, { isMine: false, assigneeDisplay: null })).toBe('claim_first')
    expect(quoteRefusalReason(403, { isMine: false, assigneeDisplay: 'MBR-1' })).toBe('other_assignee')
  })

  it('keeps every other failure generic', () => {
    expect(quoteRefusalReason(403, { isMine: true })).toBe('failed')
    expect(quoteRefusalReason(503, { isMine: false })).toBe('failed')
  })
})
