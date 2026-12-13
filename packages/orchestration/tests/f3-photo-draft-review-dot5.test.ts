// F3-05/16 and B5-02: choose two square renditions by hand for a local candidate.
// Test the preflight receipt, not an approval service, image bytes or a publishing workflow.
import { randomUUID } from 'node:crypto'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '@platform/catalog-facts'
import { factRef, formatFactValue } from '@platform/core'
import { evaluateSocialPublishGates, type SocialPostCandidate } from '@platform/guards'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
it('still requires first-post confirmation after adding two merchant photo crops to the same Instagram draft', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Local review only')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-14T09:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { growthOps } = runtime
  expect(runtime.adapters.social.sandbox).toBe(true)
  const connect = vi.spyOn(growthOps, 'connectSocialAccount')
  const publish = vi.spyOn(runtime.adapters.social, 'publishPost')
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
  const tenantId = randomUUID()
  const actor = { type: 'USER', id: randomUUID() } as const
  const audit = growthOps.auditLedger
  // The catalog and the studio share the same native B5 service instance.
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit, now })
  function register(hex: string, width: number, height: number) {
    return catalogFacts.registerAsset({ tenantId, sha256: hex.repeat(64), width, height, origin: 'MERCHANT', hasThirdPartyWatermark: false })
  }
  const front = register('b', 2400, 1600)
  const side = register('c', 1600, 2400)
  const item = catalogFacts.upsertProduct({ tenantId, modelCode: 'Harbor lamp', categoryCode: 'lighting', primaryAssetId: front.id, variants: [] })
  const draft = await catalogFacts.createCandidateFact({
    tenantId,
    actor,
    subjectType: 'PRODUCT',
    subjectId: item.id,
    attributeKey: 'rated_power',
    value: { t: 'number', n: 36, unit: 'W' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: draft.id, confirmedAtIso: now().toISOString() })
  const reader = catalogFacts.readerForTenant(tenantId)
  const [slot] = growthOps.generateWeeklyContentPlan({
    tenantId,
    platforms: ['instagram'],
    pillars: [{ code: 'PRODUCT_SPEC', labels: { en: 'Specifications', 'zh-CN': '商品规格' } }],
    confirmedFacts: await reader.confirmedFor('PRODUCT', item.id),
    weekStartIso: '2026-12-14T00:00:00.000Z',
  })
  if (!slot) throw new Error('Missing planned post')
  const fact = (await reader.getMany([slot.sourceFactId])).get(slot.sourceFactId)
  if (!fact) throw new Error('Missing selected specification')
  const post: SocialPostCandidate = {
    tenantId: slot.tenantId,
    postId: slot.slotId,
    platform: slot.platform,
    contentType: 'product_showcase',
    locale: 'en',
    text: item.modelCode + ' rated power: ' + formatFactValue(fact.value, 'en') + '.',
    structuredContent: { power: factRef(fact.id) },
    hashtags: [],
    media: [],
    idempotencyKey: slot.slotId,
  }
  function select(asset: typeof front, fx: number, fy: number) {
    const derivatives = studio.buildResponsiveImageDerivatives({ tenantId, assetId: asset.id, focalPoint: { fx, fy } })
    const square = derivatives.find((d) => d.targetWidth === 400 && d.format === 'webp')
    if (!square) throw new Error('Missing square image specification')
    const media = { id: asset.id, kind: 'image', width: square.targetWidth, height: square.targetHeight, origin: asset.origin } as const
    return { media, square }
  }
  // The reviewer controls only the human confirmation flag. Eligibility, budget and grant are fixtures.
  const facts = new Map([[fact.id, { value: fact.value, status: fact.status, valid_until: fact.validUntil }]])
  function review(candidate: SocialPostCandidate, humanConfirmedThisPost: boolean) {
    return evaluateSocialPublishGates(candidate, {
      today: '2026-12-14',
      nowUtcHour: 9,
      facts,
      allowedDomains: [],
      recentTenantPosts: [],
      recentCrossTenantPosts: [],
      walletAvailableMicros: 1000000,
      monthlySocialBudgetRemainingMicros: 500000,
      estimatedPostCostMicros: 5000,
      platformDailyLimit: 3,
      platformPublishedToday: 0,
      usedIdempotencyKeys: new Set(),
      tenantBlackoutDates: new Set(),
      tenantPausedAll: false,
      platformEmergencyPaused: false,
      grant: {
        id: 'fixture-instagram',
        status: 'ACTIVE',
        platforms: ['instagram'],
        allowedContentTypes: ['product_showcase'],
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
      humanConfirmedThisPost,
    })
  }
  const empty = review(post, false)
  const left = select(front, 0.75, 0.5)
  const right = select(side, 0.5, 0.25)
  const illustrated = { ...post, media: [left.media, right.media] }
  const waiting = review(illustrated, false)
  const approved = review(illustrated, true)
  expect(slot).toMatchObject({ tenantId, platform: 'instagram', sourceFactId: confirmed.id, status: 'PLANNED' })
  expect(post.text).toBe('Harbor lamp rated power: 36 W.')
  expect(post.media).toEqual([])
  expect([front.publishable, side.publishable]).toEqual([true, true])
  expect(front.id).not.toBe(side.id)
  expect(left.square.cropBox).toEqual({ x: 800, y: 0, width: 1600, height: 1600 })
  expect(right.square.cropBox).toEqual({ x: 0, y: 0, width: 1600, height: 1600 })
  expect(illustrated.media).toEqual([front, side].map((asset) => ({ id: asset.id, kind: 'image', origin: 'MERCHANT', width: 400, height: 400 })))
  for (const receipt of [empty, waiting, approved]) {
    expect(receipt.referencedFactIds).toEqual([confirmed.id])
    expect(receipt.gates.map((g) => g.gateNo)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(receipt.gates.filter((g) => !g.passed).map((g) => g.gateNo)).toEqual(receipt.blockedBy)
  }
  expect(empty.allowed).toBe(false)
  expect(empty.blockedBy).toEqual([4, 7])
  expect(empty.gates[3]).toMatchObject({ gateKey: 'media_compliance', reasonCode: 'missing_required_media' })
  expect(waiting.allowed).toBe(false)
  expect(waiting.blockedBy).toEqual([7])
  for (const pending of [empty, waiting]) {
    expect(pending.gates[6]).toMatchObject({ gateKey: 'grant_and_status', reasonCode: 'initial_human_confirmation_required' })
  }
  for (const ready of [waiting, approved]) {
    expect(ready.gates[3]).toMatchObject({ passed: true, reasonCode: null, detail: { mediaCount: 2 } })
  }
  expect(approved.allowed).toBe(true)
  expect(approved.blockedBy).toEqual([])
  expect(approved.gates[6]).toMatchObject({ passed: true, reasonCode: null, detail: { grantId: 'fixture-instagram' } })
  expect(runtime.wallet.listEntries(tenantId)).toEqual([])
  expect(connect).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
