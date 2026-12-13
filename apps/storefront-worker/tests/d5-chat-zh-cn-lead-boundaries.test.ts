// Dot3 S2 · D5-01/02. Local route and synthetic fact summaries, without publishing or sending.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const manufacture = '150W 灯具的制造日期标在底座标签上。'
const returns = '150W 灯具可在收货后七天内申请退换货。'

async function localChat() {
  const tenantId = 'd5000000-0000-4000-8000-000000000003'
  const hostname = 'fixture-service.example.test'
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  await runtime.adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'sample', storagePrefix: `${tenantId}/sample/` })
  const worker = createStorefrontWorker({ runtime })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const send = vi.spyOn(runtime.adapters.mail, 'sendMail')
  let turn = 0
  return async (visitorMessage: string, fact: string, dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request(`https://${hostname}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: `fixture-cn-${++turn}`, visitorMessage, publishedFactsSummary: [fact], dailyChatBudgetExhausted }),
      }),
    )
    expect(response.status).toBe(200)
    const reply = (await response.json()) as StorefrontChatReply
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.replyText).toMatch(/^\[AI Assistant\] Please note that you are chatting with an AI support assistant\./)
    expect(submit).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    return reply
  }
}

let ask: Awaited<ReturnType<typeof localChat>>
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  ask = await localChat()
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('D5: distinguish Simplified Chinese service questions from order inquiries', () => {
  it.each([
    ['如何从 150W 灯具的标签确定制造日期？', manufacture],
    ['请问 150W 灯具怎样判定制造日期？', manufacture],
    ['150W 灯具的退货期限是几天？', returns],
    ['请问 150W 灯具的换货期限有多久？', returns],
    ['请问 150W 灯具的退换货期限是多久？', returns],
  ])('answers from the matching fact for %s', async (question, fact) => {
    const reply = await ask(question, fact)
    expect(reply.mode).toBe('AI_ANSWER')
    expect(reply.replyText).toContain(fact)
  })
  it('hands off the same type of question when only another model is documented', async () => {
    const reply = await ask('请问 200W 灯具的退换货期限是多久？', returns)
    expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
    expect(reply.replyText).not.toContain(returns)
  })
  it.each([
    '这款 150W 灯具的货期是多久？',
    '能为 150W 灯具定制外壳吗？',
    '想了解 150W 灯具的退换货期限，也请提供报价。',
    '150W 灯具的退货期限是几天？下一批货期有多久？',
    '如何确定制造日期？150W 灯具能定制颜色吗？',
    '能定制 150W 灯罩吗？另外如何判定制造日期？',
    '請問 150W 燈具貨期有多長？',
    'Could you quote this 150W lamp?',
  ])('retains a separate sales intent in %s', async (question) => {
    const reply = await ask(question, returns)
    expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
    expect(reply.replyText).toContain('Please share your name, business email, and target quantity')
  })
  it('keeps budget exhaustion ahead of question and sales handling', async () => {
    const reply = await ask('请介绍 150W 灯具的换货期限，并提供报价。', returns, true)
    expect(reply.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
    expect(reply.replyText).toContain('Please leave')
  })
})
