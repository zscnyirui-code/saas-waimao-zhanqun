// Batch 47: the Chinese line under the payment actions names the same two roles as the English one.
import { expect, it } from 'vitest'
import en from '@/app/quotes/payments/[requestId]/messages.en.json'
import zh from '@/app/quotes/payments/[requestId]/messages.zh-CN.json'

it('names the owner and the finance specialist for offline reconciliation in both languages', () => {
  expect(en.actions.sectionSubtitle).toContain('Workspace Owner or Finance Specialist')
  expect(zh.actions.sectionSubtitle).toContain(`线下到账核销仅限${zh.roles.OWNER}或${zh.roles.FINANCE}`)
  expect(zh.actions.sectionSubtitle).not.toContain('平台财务')
})
