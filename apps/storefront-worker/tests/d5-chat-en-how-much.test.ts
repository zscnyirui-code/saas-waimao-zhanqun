// D5-02: one published fact must not turn a bulk pricing question into a power answer.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const fact = 'The LX150 lamp consumes 45W of power.'
const bulk = 'How much for 100 units of the LX150 lamp?'
const contact = 'Please share your name, business email, and target quantity'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function ask(visitorMessage: string, dailyChatBudgetExhausted = false) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const runtime = createPlatformBackendRuntime()
  const { edgeKv, mail } = runtime.adapters
  expect(mail.sandbox).toBe(true)
  const tenantId = 'd5000000-0000-4000-8000-000000000725'
  const hostname = 'bulk-lamps.example.test'
  await edgeKv.putRoute({ hostname, tenantId, releaseId: 'catalog', storagePrefix: 'catalog/' })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const send = vi.spyOn(mail, 'sendMail')
  const worker = createStorefrontWorker({ runtime })
  const response = await worker.fetch(
    new Request(`https://${hostname}/_api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'bulk-lamp-buyer', visitorMessage, publishedFactsSummary: [fact], dailyChatBudgetExhausted }),
    }),
  )
  expect(response.status).toBe(200)
  const reply = (await response.json()) as StorefrontChatReply
  expect(reply.aiDisclosureIncluded).toBe(true)
  expect(reply.replyText).toMatch(/^\[AI Assistant\] Please note that you are chatting with an AI support assistant\./)
  expect(submit).not.toHaveBeenCalled()
  expect(runtime.crmInquiries.listContacts(tenantId)).toStrictEqual([])
  expect(send).not.toHaveBeenCalled()
  expect(mail.listInboxForTenant(tenantId)).toStrictEqual([])
  return reply
}

it.each([bulk, 'What is the price for 100 units of the LX150 lamp?'])('invites contact without quoting or repeating the power fact: %s', async (question) => {
  const reply = await ask(question)
  expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
  expect(reply.replyText).toContain(contact)
  expect(reply.replyText).not.toMatch(/\d|[$€£¥]|\b(?:USD|EUR|GBP|CNY|dollars?)\b/i)
})

it('still answers a how-much power question using the same published product fact', async () => {
  const reply = await ask('How much power does the LX150 lamp consume?')
  expect(reply.mode).toBe('AI_ANSWER')
  expect(reply.replyText).toContain(fact)
  expect(reply.replyText).not.toContain(contact)
})

it('puts an exhausted daily budget ahead of both the bulk inquiry and the matching fact', async () => {
  const reply = await ask(bulk, true)
  expect(reply.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
  expect(reply.replyText).not.toContain(contact)
  expect(reply.replyText).not.toContain(fact)
})
