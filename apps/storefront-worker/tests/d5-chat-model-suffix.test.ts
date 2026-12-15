// D5-01/03: only local synthetic published summaries through the Worker; no buyer or model traffic.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const question = 'What is the lamp finish for model LX15-B?'
const bronze = 'The LX15-A lamp has a bronze finish.'
const pearl = 'The LX15-B lamp has a pearl finish.'
const series = 'The lamp family offers a choice of finish.'

async function setup() {
  const offline = new Error('No external calls or lead creation during catalog matching')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const runtime = createPlatformBackendRuntime()
  const { edgeKv, mail } = runtime.adapters
  expect(runtime.adapters.profile).toBe('local')
  expect(mail.sandbox).toBe(true)
  const tenantId = 'd5000000-0000-4000-8000-000000001025'
  const hostname = 'lamp-suffix.example.test'
  await edgeKv.putRoute({ hostname, tenantId, releaseId: 'demo', storagePrefix: tenantId + '/demo/' })
  const worker = createStorefrontWorker({ runtime })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry').mockRejectedValue(offline)
  const send = vi.spyOn(mail, 'sendMail').mockRejectedValue(offline)
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  let turn = 0
  return async (visitorMessage: string, publishedFactsSummary: string[], dailyChatBudgetExhausted = false) => {
    const response = await worker.fetch(
      new Request('https://' + hostname + '/_api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'suffix-' + ++turn, visitorMessage, publishedFactsSummary, dailyChatBudgetExhausted }),
      }),
    )
    expect(response.status).toBe(200)
    const reply = (await response.json()) as StorefrontChatReply
    expect(reply.aiDisclosureIncluded).toBe(true)
    expect(reply.replyText.startsWith('[AI Assistant] Please note that you are chatting with an AI support assistant.')).toBe(true)
    for (const action of [network, submit, send, invoke]) expect(action).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listContacts(tenantId)).toEqual([])
    expect(mail.listInboxForTenant(tenantId)).toEqual([])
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

it.each([
  { request: question, facts: [bronze, pearl], expected: pearl, excluded: 'bronze' },
  { request: question, facts: [pearl, bronze], expected: pearl, excluded: 'bronze' },
  { request: 'What finish does MODEL (lx15-a) have?', facts: [pearl, bronze], expected: bronze, excluded: 'pearl' },
  { request: question, facts: [pearl], expected: pearl, excluded: 'bronze' },
])('answers only from the requested variant: $request / $facts', async ({ request, facts, expected, excluded }) => {
  const reply = await ask(request, facts)
  expect(reply.mode).toBe('AI_ANSWER')
  expect(reply.replyText).toContain(expected)
  expect(reply.replyText).not.toContain(excluded)
})

it.each([bronze, 'The LX15-B2 lamp has a brushed finish.'])('hands off rather than using a sibling: %s', async (other) => {
  const reply = await ask(question, [other])
  expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
  expect(reply.replyText).toContain('I will ask a colleague to follow up with you.')
  expect(reply.replyText).not.toContain(other)
})

it.each([
  { request: question, facts: [series] },
  { request: 'Compare the lamp finish for model LX15-A and model LX15-B.', facts: [bronze, pearl] },
])('keeps series-only and comparison behavior: $request', async ({ request, facts }) => {
  const reply = await ask(request, facts)
  expect(reply.mode).toBe('AI_ANSWER')
  for (const fact of facts) expect(reply.replyText).toContain(fact)
})

it.each([
  ['What is the price for model LX15-B?', false, 'LEAD_CAPTURE_PROMPT'],
  ['What warranty covers model LX15-B?', false, 'HANDOFF_TO_COLLEAGUE'],
  [question, true, 'BUDGET_DEGRADED_LEAVE_MESSAGE'],
] as const)('retains routing priority for %s → %s / %s', async (request, exhausted, mode) => {
  const reply = await ask(request, [bronze, pearl], exhausted)
  expect(reply.mode).toBe(mode)
  expect(reply.replyText).not.toContain(bronze)
  expect(reply.replyText).not.toContain(pearl)
})
