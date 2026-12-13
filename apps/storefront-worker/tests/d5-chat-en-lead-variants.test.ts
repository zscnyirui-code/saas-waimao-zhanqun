// D5-02: normal buyer questions through the local Worker; no external models or delivery.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const lamp = 'The LX150 lamp has a blue finish.'
const disclosure = '[AI Assistant] Please note that you are chatting with an AI support assistant.'
const prompt = 'Please share your name, business email, and target quantity'

async function createLocalChat() {
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const tenantId = 'd5000000-0000-4000-8000-000000000524'
  const hostname = 'lamps-524.example.test'
  await runtime.adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'catalog', storagePrefix: `${tenantId}/catalog/` })
  const worker = createStorefrontWorker({ runtime })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const send = vi.spyOn(runtime.adapters.mail, 'sendMail')
  let turn = 0

  return async (visitorMessage: string, dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request(`https://${hostname}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: `en-buyer-${++turn}`, visitorMessage, publishedFactsSummary: [lamp], dailyChatBudgetExhausted }),
      }),
    )
    expect(response.status).toBe(200)
    const reply = (await response.json()) as StorefrontChatReply
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.replyText.startsWith(disclosure)).toBe(true)
    expect(submit).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listContacts(tenantId)).toEqual([])
    return reply
  }
}

let ask: Awaited<ReturnType<typeof createLocalChat>>
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  ask = await createLocalChat()
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function expectContactPrompt(reply: StorefrontChatReply) {
  expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
  expect(reply.replyText).toContain(prompt)
  expect(reply.replyText).toContain('depend on your exact order specifications')
  expect(reply.replyText).not.toMatch(/\d|[$€£¥]|guarantee|certified|we promise/i)
}

describe('D5-02: English lead intent at the storefront chat endpoint', () => {
  // Each positive has a matching product fact but just one commercial expression.
  it.each([
    'What are your unit prices for the LX150 lamp?',
    'What are the lead times for the LX150 lamp?',
    'What is the lead-time for the LX150 lamp?',
    'Can you customise the finish of the LX150 lamp?',
  ])('offers contact instead of answering from the lamp fact: %s', async (message) => {
    expectContactPrompt(await ask(message))
  })

  it.each(['Can I get a quote for LX150?', '这款灯的单价是多少？', '請問這款燈具的貨期？'])('keeps existing sales intent: %s', async (message) => {
    expectContactPrompt(await ask(message))
  })

  it.each(['Who handles customs duties?', 'How do I reach customer support?', 'Can you explain the word priceless?'])(
    'keeps whole-word boundaries without inventing an answer: %s',
    async (message) => {
      const reply = await ask(message)
      expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
      expect(reply.replyText).not.toContain(prompt)
    },
  )

  it('still answers an ordinary color question from the matching fact', async () => {
    const reply = await ask('What is the finish on the LX150 lamp?')
    expect(reply.mode).toBe('AI_ANSWER')
    expect(reply.replyText).toContain(lamp)
  })

  it('keeps budget exhaustion ahead of a matching commercial expression', async () => {
    const reply = await ask('Can you customise the LX150 lamp?', true)
    expect(reply.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
    expect(reply.replyText).not.toContain(prompt)
  })
})
