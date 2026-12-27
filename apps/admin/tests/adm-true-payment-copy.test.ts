// The merchant app's onboarding and self-check must not send merchants to a payment provider that is not connected.
import { describe, expect, it } from 'vitest'
import diagEn from '../src/app/help/diagnostics/messages.en.json'
import diagZh from '../src/app/help/diagnostics/messages.zh-CN.json'
import en from '../src/app/onboarding/messages/en.json'
import zh from '../src/app/onboarding/messages/zh-CN.json'

describe('payment guidance in onboarding and self-check', () => {
  it('promises no provider approval and no live provider', () => {
    expect(JSON.stringify([en, diagEn])).not.toMatch(/payment provider approval|T2 payment approval|connect a payment provider/i)
    expect(JSON.stringify([zh, diagZh])).not.toMatch(/支付机构审核|连接支付机构/)
  })

  it('points the payment task at the bank account settings and says receipts are recorded by hand', () => {
    expect(en.l11.tasks.payment).toMatchObject({ href: '/settings/payments', desc: expect.stringContaining('by hand') })
    expect(zh.l11.tasks.payment).toMatchObject({ href: '/settings/payments', desc: expect.stringContaining('手工') })
  })
})
