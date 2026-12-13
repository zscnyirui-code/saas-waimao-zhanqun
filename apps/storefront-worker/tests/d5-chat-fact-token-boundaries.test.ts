// D5-01: normal buyer questions through the local Worker, using only synthetic product summaries.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const nearModel = 'The LX150 lamp has a bronze finish.'
const nearPower = 'Output: 150W, matte housing.'
const exactModel = 'The (LX15) lamp has a silver finish.'
const exactPower = 'Output: 50w, gloss housing.'
const disclosure = '[AI Assistant] Please note that you are chatting with an AI support assistant.'

async function setup() {
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const hostname = 'catalog-tokens.example.test'
  const tenantId = 'd5000000-0000-4000-8000-000000000015'
  await runtime.adapters.edgeKv.putRoute({ hostname, tenantId, releaseId: 'catalog', storagePrefix: `${tenantId}/catalog/` })
  const worker = createStorefrontWorker({ runtime })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const send = vi.spyOn(runtime.adapters.mail, 'sendMail')
  let turn = 0

  return async (visitorMessage: string, publishedFactsSummary: readonly string[], dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request(`https://${hostname}/_api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: `catalog-${++turn}`, visitorMessage, publishedFactsSummary, dailyChatBudgetExhausted }),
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

let ask: Awaited<ReturnType<typeof setup>>
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  ask = await setup()
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('D5: match model and power tokens, not fragments of other catalog entries', () => {
  it.each([
    ['LX15?', nearModel],
    ['50W?', nearPower],
    ['LX15?', 'The BLX15S has an amber lens.'],
    ['What about the LX15 lamp?', nearModel],
  ])('hands off %s rather than answering from %s', async (question, other) => {
    const reply = await ask(question, [other])
    expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
    expect(reply.replyText).not.toContain(other)
  })

  it.each([
    ['What about (lX15)?', exactModel, nearModel],
    ['Is it 50W?', exactPower, nearPower],
  ])('selects only the matching fact for %s, regardless of input order', async (question, exact, other) => {
    for (const facts of [
      [other, exact],
      [exact, other],
    ]) {
      const reply = await ask(question, facts)
      expect(reply.mode).toBe('AI_ANSWER')
      expect(reply.replyText).toContain(exact)
      expect(reply.replyText).not.toContain(other)
    }
  })

  it.each([
    ['lX15?', exactModel],
    ['(50W)?', exactPower],
    ['50?', 'Carton size: 50 pieces.'],
    ['Bronze finish?', nearModel],
    ['Lamp housing?', 'Lamps with polished housings.'],
  ])('retains a complete numeric match or two independent text hits: %s', async (question, fact) => {
    const reply = await ask(question, [fact])
    expect(reply.mode).toBe('AI_ANSWER')
    expect(reply.replyText).toContain(fact)
  })

  it.each([
    ['50?', exactPower],
    ['Lamp?', nearModel],
  ])('does not promote a numeric fragment or a single ordinary word: %s', async (question, fact) => {
    const reply = await ask(question, [fact])
    expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
    expect(reply.replyText).not.toContain(fact)
  })

  it.each([
    ['What is the price for LX15?', false, 'LEAD_CAPTURE_PROMPT'],
    ['What warranty covers LX15?', false, 'HANDOFF_TO_COLLEAGUE'],
    ['What is the price for LX15?', true, 'BUDGET_DEGRADED_LEAVE_MESSAGE'],
  ] as const)('retains %s (budget exhausted: %s) → %s before fact answers', async (question, exhausted, mode) => {
    const reply = await ask(question, [exactModel], exhausted)
    expect(reply.mode).toBe(mode)
    expect(reply.replyText).not.toContain(exactModel)
  })
})
