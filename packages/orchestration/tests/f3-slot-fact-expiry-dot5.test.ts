// B2-11/12 and F3-02/15. The caller maps a slot to a candidate, records the
// selected fact and supplies the review clock. No scheduler or publishing adapter runs.
import { randomUUID } from 'node:crypto'
import { factRef, formatFactValue, scanFactRefs } from '@platform/core'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { evaluateSocialPublishGates, type SocialPostCandidate } from '@platform/guards'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('checks rating validity on the scheduled day and lists only the posts bound to each corrected rating', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Local preflight only')
  })
  vi.stubGlobal('fetch', network)
  let instant = '2026-12-13T09:00:00.000Z'
  const now = () => new Date(instant)
  const runtime = createPlatformBackendRuntime({ now })
  const { catalogFacts, growthOps } = runtime
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.social.sandbox).toBe(true)
  const connect = vi.spyOn(growthOps, 'connectSocialAccount')
  const publish = vi.spyOn(runtime.adapters.social, 'publishPost')
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
  const tenantId = randomUUID()
  const actor = { type: 'USER', id: randomUUID() } as const
  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Workshop Lamp', categoryCode: 'lighting', variants: [] })
  const reader = catalogFacts.readerForTenant(tenantId)
  const usages = catalogFacts.usageRecorderForTenant(tenantId)
  const draft = (watts: number, validUntil: string) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: product.id,
      attributeKey: 'rated_power',
      sourceKind: 'MERCHANT_INPUT',
      value: { t: 'number', n: watts, unit: 'W' },
      validUntil,
    })
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: instant })
  const first = (await confirm((await draft(48, '2026-12-15')).id)).confirmed
  const week = growthOps.generateWeeklyContentPlan({
    tenantId,
    platforms: ['linkedin', 'facebook'],
    pillars: [{ code: 'PRODUCT_SPEC', labels: { en: 'Product specification', 'zh-CN': '商品参数' } }],
    confirmedFacts: await reader.confirmedFor('PRODUCT', product.id),
    weekStartIso: '2026-12-14T00:00:00.000Z',
  })
  const [monday, tuesday] = week
  if (!monday || !tuesday) throw new Error('Expected two slots')
  const planned = { tenantId, sourceFactId: first.id, status: 'PLANNED' }
  expect(week).toMatchObject([
    { ...planned, platform: 'linkedin', scheduledAtIso: '2026-12-14T09:00:00.000Z' },
    { ...planned, platform: 'facebook', scheduledAtIso: '2026-12-15T10:00:00.000Z' },
  ])
  expect(monday.slotId).not.toBe(tuesday.slotId)

  async function bind(slot: PlannedSocialSlot, factId = slot.sourceFactId) {
    const fact = (await reader.getMany([factId])).get(factId)
    if (!fact) throw new Error('Expected the selected product fact')
    const structuredContent = { power: factRef(factId) }
    await usages.replaceUsages({ type: 'SOCIAL_POST', id: slot.slotId }, scanFactRefs(structuredContent).refs)
    return {
      postId: slot.slotId,
      tenantId: slot.tenantId,
      platform: slot.platform,
      contentType: 'product_showcase',
      locale: 'en',
      text: 'Workshop lamp rated power: ' + formatFactValue(fact.value, 'en') + '.',
      structuredContent,
      hashtags: [],
      media: [],
      idempotencyKey: slot.slotId,
    } satisfies SocialPostCandidate
  }
  async function review(post: SocialPostCandidate, factId: string, problem?: 'expired' | 'not_confirmed') {
    const ids = scanFactRefs(post.structuredContent).refs.map((r) => r.factId)
    const facts = new Map([...(await reader.getMany(ids))].map(([id, f]) => [id, { value: f.value, status: f.status, valid_until: f.validUntil }] as const))
    // Only the ledger, planner and preflight run. These ordinary inputs do not authorize or trigger delivery.
    const result = evaluateSocialPublishGates(post, {
      today: instant.slice(0, 10),
      nowUtcHour: now().getUTCHours(),
      facts,
      allowedDomains: [],
      recentTenantPosts: [],
      recentCrossTenantPosts: [],
      walletAvailableMicros: 1_000_000,
      monthlySocialBudgetRemainingMicros: 500_000,
      estimatedPostCostMicros: 5_000,
      platformDailyLimit: 3,
      platformPublishedToday: 0,
      usedIdempotencyKeys: new Set(),
      tenantBlackoutDates: new Set(),
      tenantPausedAll: false,
      platformEmergencyPaused: false,
      grant: {
        id: 'fixture-' + post.platform,
        status: 'ACTIVE',
        platforms: [post.platform],
        allowedContentTypes: [post.contentType],
        allowedLocales: ['en'],
        weeklyLimit: 3,
        publishedThisWeek: 0,
        allowAiEditedMedia: false,
        validUntilDate: '2027-01-01',
      },
      accountHealthy: true,
      consecutiveFailures: 0,
      tenantTrustLevel: 'T1',
      initialConfirmRequiredCount: 10,
      confirmedPublishedCount: 0,
      humanConfirmedThisPost: true,
    })

    expect(result.referencedFactIds).toEqual([factId])
    expect(result.allowed).toBe(!problem)
    expect(result.blockedBy).toEqual(problem ? [1] : [])
    expect(result.gates.map((g) => g.gateNo)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(result.gates.slice(1).every((g) => g.passed)).toBe(true)
    if (problem) {
      expect(result.gates[0]).toMatchObject({
        passed: false,
        reasonCode: 'fact_' + problem,
        detail: { factProblems: [{ pointer: '/power', factId, reason: problem }], outputIssues: [{ code: 'unbound_numeric_claim', matched: '48 W' }] },
      })
    } else expect(result.gates[0]).toMatchObject({ passed: true, reasonCode: null })
  }

  const earlier = await bind(monday)
  const later = await bind(tuesday)
  expect(earlier.text).toBe('Workshop lamp rated power: 48 W.')
  expect(later.text).toBe(earlier.text)

  instant = monday.scheduledAtIso
  await review(earlier, first.id)
  await review(later, first.id) // Same candidate, still valid on the previous day.
  instant = tuesday.scheduledAtIso
  expect((await reader.getMany([first.id])).get(first.id)).toMatchObject({ status: 'CONFIRMED', validUntil: '2026-12-15' })
  await review(later, first.id, 'expired')

  const revision = await draft(52, '2027-01-18')
  expect(revision.status).toBe('DRAFT')
  await review(later, first.id, 'expired')
  const correction = await confirm(revision.id)
  expect(correction.supersededFactId).toBe(first.id)
  expect(correction.affectedConsumers).toHaveLength(2)
  expect(correction.affectedConsumers).toEqual(expect.arrayContaining(week.map((slot) => ({ type: 'SOCIAL_POST', id: slot.slotId }))))
  expect((await reader.getMany([first.id])).get(first.id)?.status).toBe('SUPERSEDED')
  await review(later, first.id, 'not_confirmed')

  // Editing one candidate changes its binding, not the saved plan or the other post.
  const updated = await bind(tuesday, revision.id)
  expect(updated.postId).toBe(later.postId)
  expect(updated.text).toBe('Workshop lamp rated power: 52 W.')
  expect(tuesday.sourceFactId).toBe(first.id)
  await review(updated, revision.id)
  const next = await confirm((await draft(55, '2027-01-28')).id)
  expect(next.supersededFactId).toBe(revision.id)
  expect(next.affectedConsumers).toEqual([{ type: 'SOCIAL_POST', id: tuesday.slotId }])
  const final = await bind(tuesday, next.confirmed.id)
  expect(final.text).toBe('Workshop lamp rated power: 55 W.')
  await review(final, next.confirmed.id)
  for (const call of [network, connect, publish, invoke]) expect(call).not.toHaveBeenCalled()
})
