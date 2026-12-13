// Dot3 S2 · D5-02 / D5-03. Synthetic visitors through the actual offline Worker.
// The result is a prompt only: no contact data, submitted inquiry or delivery.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'd5000000-0000-4000-8000-000000000001'
const fact = '150W 工業燈有白色和灰色兩種外殼。'
const traditional = [
  '可以提供這款燈具的報價嗎？',
  '想了解這款燈的價格。',
  '請問這款燈的單價是多少？',
  '這款燈一盞多少錢？',
  '請問目前的貨期是多久？',
  '這款燈具的交貨期有多長？',
  '這款燈的起訂量是多少？',
  '請問有客製化服務嗎？',
  '可以客製這款燈具嗎？',
  '能否按圖訂製燈罩？',
  '你們能提供貼牌服務嗎？',
]
async function localSite() {
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-lights')
  const releaseId = 'fixture-products'
  await runtime.siteEngine.publishStaticRelease({
    tenantId,
    releaseId,
    trustLevel: 'T0',
    files: { 'index.html': { content: fact, contentType: 'text/html; charset=utf-8' } },
  })
  expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId, releaseId })
  const worker = createStorefrontWorker({ runtime })
  const intake = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const send = vi.spyOn(runtime.adapters.mail, 'sendMail')
  let turn = 0
  return async (visitorMessage: string, dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request(`https://${host}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: `fixture-chat-${++turn}`, visitorMessage, publishedFactsSummary: [fact], dailyChatBudgetExhausted }),
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    const reply = (await response.json()) as StorefrontChatReply
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.replyText).toMatch(/^\[AI Assistant\] Please note that you are chatting with an AI support assistant\./)
    expect(intake).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listContacts(tenantId)).toStrictEqual([])
    return reply
  }
}

let ask: Awaited<ReturnType<typeof localSite>>
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  ask = await localSite()
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function expectPrompt(reply: StorefrontChatReply) {
  expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
  // The existing conditional prompt asks the merchant to quote, not a price or delivery promise.
  expect(reply.replyText).toContain('depend on your exact order specifications')
  expect(reply.replyText).toContain('Please share your name, business email, and target quantity')
  expect(reply.replyText).not.toMatch(/\d|[$€¥]|guarantee|certified|保證|認證/i)
}

describe('D5: ordinary Traditional Chinese commerce requests use the existing lead prompt', () => {
  it.each(traditional)('%s', async (question) => {
    expectPrompt(await ask(question))
  })
  it('keeps the established English and Simplified Chinese commerce flow', async () => {
    for (const question of ['Could you quote this lamp?', '请问这款灯的起订量是多少？']) {
      expectPrompt(await ask(question))
    }
  })
  it('answers an ordinary product question from the supplied specification, not a sales prompt', async () => {
    const answer = await ask('請問 150W 工業燈有哪些外殼顏色？')
    expect(answer.mode).toBe('AI_ANSWER')
    expect(answer.replyText).toContain(fact)
  })
  it('keeps the exhausted-budget leave-message flow even when a buyer requests a quote', async () => {
    const answer = await ask('請提供這款燈的報價。', true)
    expect(answer.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
    expect(answer.replyText).toContain('Please leave')
  })
})
