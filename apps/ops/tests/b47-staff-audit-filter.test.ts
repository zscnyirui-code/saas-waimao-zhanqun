// Batch 47: a free-limit change is recorded (FREE_LIMIT_ADJUST) and worded, so the staff audit filter must offer it.
import { expect, it } from 'vitest'
import en from '@/app/staff-audit/messages.en.json'
import { STAFF_AUDIT_ACTION_TYPES } from '@/app/staff-audit/staff-audit-model'

it('offers free-limit changes in the action filter', () => {
  expect(STAFF_AUDIT_ACTION_TYPES).toContain('FREE_LIMIT_ADJUST')
  expect(en.actions.FREE_LIMIT_ADJUST).toBe('Free limit change')
})
