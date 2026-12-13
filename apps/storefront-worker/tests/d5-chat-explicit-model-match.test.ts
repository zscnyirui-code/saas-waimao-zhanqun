// D5-01/03. Local catalog samples only. No live route, buyer contact, or model invocation.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const finish = 'What is the lamp finish for model LX15?'
const matching = 'The (lX15) lamp has a pearl finish.'
const other = 'The LX150 lamp has a graphite finish.'
const general = 'The lamp family offers a choice of finish.'
const disclosure = '[AI Assistant] Please note that you are chatting with an AI support assistant.'

async function catalog() {
  const offline = new Error('Synthetic local chat only')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const runtime = createPlatformBackendRuntime()
  const { edgeKv, mail } = runtime.adapters
  expect(runtime.adapters.profile).toBe('local')
  expect(mail.sandbox).toBe(true)
  const hostname = 'catalog-variants.example.test'
  const tenantId = 'd5000000-0000-4000-8000-000000000925'
  await edgeKv.putRoute({ hostname, tenantId, releaseId: 'sample', storagePrefix: tenantId + '/sample/' })
  const worker = createStorefrontWorker({ runtime })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry').mockRejectedValue(offline)
  const send = vi.spyOn(mail, 'sendMail').mockRejectedValue(offline)
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  let turn = 0
  return async (visitorMessage: string, publishedFactsSummary: readonly string[], dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request('https://' + hostname + '/_api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'variant-' + ++turn, visitorMessage, publishedFactsSummary, dailyChatBudgetExhausted }),
      }),
    )
    expect(response.status).toBe(200)
    const reply = (await response.json()) as StorefrontChatReply
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.replyText.startsWith(disclosure)).toBe(true)
    for (const action of [network, submit, send, invoke]) expect(action).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listContacts(tenantId)).toStrictEqual([])
    expect(mail.listInboxForTenant(tenantId)).toStrictEqual([])
    return reply
  }
}

let ask: Awaited<ReturnType<typeof catalog>>
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  ask = await catalog()
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [finish, other],
  [finish, general],
  ['Which lamp finish does model RB7 have?', 'The BRB7 lamp has a brushed finish.'],
])('ordinary words cannot replace an explicit model match: %s / %s', async (question, fact) => {
  const reply = await ask(question, [fact])
  expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
  expect(reply.replyText).toContain('I will ask a colleague to follow up with you.')
  expect(reply.replyText).not.toContain(fact)
})

it.each([
  { question: finish, facts: [other, matching] },
  { question: finish, facts: [matching, other] },
  { question: 'What is the lamp finish for MODEL (lx15)?', facts: [other, matching] },
])('answers only from the complete model token: $question / $facts', async ({ question, facts }) => {
  const reply = await ask(question, facts)
  expect(reply.mode).toBe('AI_ANSWER')
  expect(reply.replyText).toContain(matching)
  expect(reply.replyText).not.toContain(other)
})

it.each([
  { question: 'Which lamp finish is offered?', facts: [general] },
  { question: 'What is the lamp finish for model LX15-B?', facts: [general] },
  { question: 'Compare the lamp finish for model LX15 and model LX150.', facts: [matching, other] },
  { question: 'What is the lamp finish for model LX15?', facts: [matching] },
])('retains the existing matches: $question', async ({ question, facts }) => {
  const reply = await ask(question, facts)
  expect(reply.mode).toBe('AI_ANSWER')
  for (const fact of facts) expect(reply.replyText).toContain(fact)
})

it.each([
  ['What are the prices for model LX15?', false, 'LEAD_CAPTURE_PROMPT'],
  ['What warranty covers model LX15?', false, 'HANDOFF_TO_COLLEAGUE'],
  ['How much for model LX15?', true, 'BUDGET_DEGRADED_LEAVE_MESSAGE'],
  [finish, true, 'BUDGET_DEGRADED_LEAVE_MESSAGE'],
] as const)('preserves priority before fact matching: %s → %s / %s', async (question, exhausted, mode) => {
  const reply = await ask(question, [matching, other], exhausted)
  expect(reply.mode).toBe(mode)
  expect(reply.replyText).not.toContain(matching)
  expect(reply.replyText).not.toContain(other)
})
