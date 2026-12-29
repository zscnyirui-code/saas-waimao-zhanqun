// Batch 40: the KYB page no longer points at a list it does not have.
import { describe, expect, it } from 'vitest'
import en from '@/app/settings/kyb/messages.en.json'
import zh from '@/app/settings/kyb/messages.zh-CN.json'

describe('b40: what a workspace with nothing submitted is told', () => {
  it('names the link that is on the page', () => {
    for (const copy of [zh, en]) {
      expect(copy.matrix.phases.NOT_SUBMITTED.summary).toContain(copy.degraded.submitLink)
      expect(copy.matrix.phases.NOT_SUBMITTED.summary).not.toMatch(/清单|checklist/)
    }
  })
})
