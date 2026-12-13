// H3-05 / A7-04,07. This exercises explicit caller-side correlation of local help
// answers and feedback, not automatic tracing, grading, model inference or UI.
import { createHash, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '../src/index.ts'

const scene = 'help.inquiry'
const article = { slug: 'inquiry-history', title: 'Inquiry history', category: 'INQUIRY' as const }
const initial = 'Open the inquiry details.'
const corrected = 'Open the inquiry details and select the conversation timeline to view previous messages.'

async function shop(runtime: PlatformBackendRuntime, slug: string, ip: string) {
  const { tenancy, adapters, orchestration, growthOps } = runtime
  const userId = randomUUID()
  const otp = await tenancy.requestLoginOtp({ ip, email: slug + '@example.test' })
  if (!otp.codeForLocalDevOnly) throw new Error('Local login required')
  const { tenant } = await tenancy.registerWithOtp({
    ip,
    userId,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    tenantName: slug,
    tenantSlug: slug,
    idempotencyKey: slug + '-owner',
  })
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })
  const traces = adapters.observability
  function ask() {
    return orchestration.answerHelpCenterQuestion(ctx, 'Where can I find previous messages for an inquiry?')
  }

  // The caller records a digest of the answer, not a new knowledge version or a model run.
  async function track(answer: string) {
    const traceName = article.slug + '/' + createHash('sha256').update(answer).digest('hex')
    const { traceId } = await traces.recordTrace({ tenantId, traceName, model: 'local-article-lookup', redactedInput: article.slug, latencyMs: 0 })
    return { traceId, traceName, scores: {} }
  }
  function complain(traceId: string, reason: string) {
    return orchestration.submitNegativeGenerationFeedback(ctx, { scene, traceId, rawReasonText: reason + ' Contact: ' + slug + '@example.test' })
  }
  const candidates = () => orchestration.listH3FeedbackCandidates(tenantId)
  const events = () => growthOps.auditLedger.queryForTenant(tenantId).filter((row) => row.action === 'h3.negative_feedback_submitted')
  const history = () => traces.listTraces(tenantId)
  return { tenantId, userId, ask, track, complain, candidates, events, history }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

type Shop = Awaited<ReturnType<typeof shop>>

async function read(shop: Shop, expected: string) {
  const result = shop.ask()
  expect(result).toMatchObject({
    matchedArticleSlugs: [article.slug],
    executedSideEffects: 0,
    refusedWriteAttempt: false,
  })
  expect(result.answer).toContain(expected)
  if (expected === initial) expect(result.answer).not.toContain('conversation timeline')
  return shop.track(result.answer)
}

function checkFeedback(shop: Shop, traceId: string, reason: string, createdAtIso: string) {
  const { tenantId, userId } = shop
  const record = shop.complain(traceId, reason)
  expect(record).toMatchObject({ tenantId, scene, traceId, createdAtIso })
  expect(record.sanitizedReason).toContain(reason)
  expect(record.sanitizedReason).toContain('[[PII_EMAIL_')
  expect(record.sanitizedReason).not.toContain('example.test')
  expect(shop.candidates()).toStrictEqual([record])
  const events = shop.events()
  expect(events).toMatchObject([{ tenantId, actorKind: 'USER', actorId: userId, targetType: 'eval_feedback', targetId: record.id, createdAtIso }])
  expect(events[0]?.safeMetadata).toStrictEqual({ scene, traceId })
  return record
}

it('keeps feedback on the original help answer when the same article is revised before a second merchant responds', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Offline help only')
  })
  vi.stubGlobal('fetch', outbound)
  let instant = '2026-12-13T02:40:00.000Z'
  const runtime = createPlatformBackendRuntime({ now: () => new Date(instant) })
  const { adapters, orchestration, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.observability.impl).toBe('builtin')
  expect(adapters.mail.sandbox).toBe(true)
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
  const chat = vi.spyOn(adapters.modelGateway, 'completeChat')
  const a = await shop(runtime, 'studio-one', '192.0.2.40')
  const b = await shop(runtime, 'studio-two', '192.0.2.41')
  expect(a.tenantId).not.toBe(b.tenantId)
  orchestration.registerHelpArticle({ ...article, body: initial })
  const firstA = await read(a, initial)
  const firstB = await read(b, initial)
  expect(firstB.traceName).toBe(firstA.traceName)
  const early = checkFeedback(a, firstA.traceId, 'Missing history tab.', instant)
  expect(b.candidates()).toEqual([])
  expect(b.events()).toEqual([])

  instant = '2026-12-13T02:49:00.000Z'
  orchestration.registerHelpArticle({ ...article, body: corrected })
  const nextA = await read(a, corrected)
  const nextB = await read(b, corrected)
  expect(nextB.traceName).toBe(nextA.traceName)
  expect(nextA.traceName).not.toBe(firstA.traceName)
  expect(new Set([firstA, firstB, nextA, nextB].map((row) => row.traceId)).size).toBe(4)
  expect(a.candidates()).toStrictEqual([early])
  expect(b.candidates()).toEqual([])

  // B comments on the still-open original answer, not the most recent one.
  instant = '2026-12-13T02:54:00.000Z'
  const late = checkFeedback(b, firstB.traceId, 'Missing timeline steps.', instant)
  expect(late.id).not.toBe(early.id)
  for (const [merchant, first, next, feedback] of [
    [a, firstA, nextA, early],
    [b, firstB, nextB, late],
  ] as const) {
    expect(merchant.history()).toStrictEqual([first, next])
    expect(merchant.candidates()).toStrictEqual([feedback])
    expect(merchant.events().map((row) => row.safeMetadata)).toStrictEqual([{ scene, traceId: first.traceId }])
    expect(adapters.mail.listInboxForTenant(merchant.tenantId)).toEqual([])
    expect(runtime.wallet.listEntries(merchant.tenantId)).toEqual([])
  }
  expect(growthOps.auditLedger.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  for (const call of [invoke, chat, outbound]) expect(call).not.toHaveBeenCalled()
})
