// Dot3 S2 · D5-02. A manufacturing date or a return window is not an order inquiry.
// Use a verified product match (150W) so that a generic handoff is not mistaken for success.
import type { StorefrontChatReply } from '@platform/crm-inquiries'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'd5000000-0000-4000-8000-000000000002'
const manufacture = '150W 燈具的製造日期標在燈座標籤上。'
const returns = '150W 燈具可於收到後七天內申請退換貨。'
let worker: ReturnType<typeof createStorefrontWorker>
let url: string
let turn = 0
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-lamp-service')
  await runtime.siteEngine.publishStaticRelease({
    tenantId,
    releaseId: 'product-service',
    trustLevel: 'T0',
    files: { 'index.html': { content: manufacture + returns, contentType: 'text/html; charset=utf-8' } },
  })
  expect(await runtime.adapters.edgeKv.resolveHost(host)).toMatchObject({ tenantId })
  worker = createStorefrontWorker({ runtime })
  url = `https://${host}/_api/chat`
})
afterAll(() => {
  vi.unstubAllEnvs()
})

async function ask(visitorMessage: string, fact: string) {
  const response = await worker.fetch(
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: `fixture-context-${++turn}`, visitorMessage, publishedFactsSummary: [fact] }),
    }),
  )
  expect(response.status).toBe(200)
  const reply = (await response.json()) as StorefrontChatReply
  expect(reply.aiDisclosureIncluded).toBe(true)
  expect(reply.replyText).toMatch(/^\[AI Assistant\]/)
  return reply
}

describe('D5: Traditional Chinese word context in the real offline storefront chat', () => {
  it.each([
    ['請問 150W 燈具如何確定製造日期？', manufacture],
    ['怎樣從 150W 燈的標籤判定製造日期？', manufacture],
    ['請問 150W 商品的退貨期限是幾天？', returns],
    ['請問 150W 燈具的換貨期限是多久？', returns],
    ['請問 150W 燈具的退換貨期限是多久？', returns],
  ])('answers the published fact for %s', async (question, fact) => {
    const reply = await ask(question, fact)
    expect(reply.mode).toBe('AI_ANSWER')
    expect(reply.replyText).toContain(fact)
  })

  it.each([
    '可以定製一款 150W 燈具外殼嗎？',
    '請問 150W 燈具的貨期有多長？',
    '想了解 150W 燈具的退貨期限，也請提供報價。',
    '我想知道 150W 燈具的退換貨期限，也能定製外殼嗎？',
    '能否提供 150W 燈具的報價，並說明換貨期限？',
  ])('still requests order details for %s', async (question) => {
    const reply = await ask(question, returns)
    expect(reply.mode).toBe('LEAD_CAPTURE_PROMPT')
    expect(reply.replyText).toContain('Please share')
  })
})
