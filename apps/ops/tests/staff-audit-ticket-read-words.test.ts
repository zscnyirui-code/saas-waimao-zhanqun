// A staff read of a ticket must read as viewing it, not as a ticket being created.
import { describe, expect, it } from 'vitest'
import en from '../src/app/staff-audit/messages.en.json'
import zhCN from '../src/app/staff-audit/messages.zh-CN.json'

describe('staff audit words', () => {
  it('a ticket read says viewed', () => {
    expect(en.actions.SUPPORT_TICKET_READ).toBe('Ticket viewed')
    expect(zhCN.actions.SUPPORT_TICKET_READ).toBe('查看工单')
  })
})
