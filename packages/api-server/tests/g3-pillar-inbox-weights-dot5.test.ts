// G3-03 with F2-01, D1-06 and D2-07. The caller counts merchant inbox rows,
// not delivery attempts, and explicitly passes the totals to the weight calculator.

import { randomUUID } from 'node:crypto'
import type { InquiryRecord } from '@platform/crm-inquiries'
import { createMediaStudioAndOpsPanoramaSuite } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

const base = { product_highlights: 4000, application_cases: 3500, factory_strength: 2500 }
async function merchant(now: () => Date) {
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters } = runtime
  if (adapters.profile !== 'local' || !adapters.mail.sandbox || !adapters.payment.sandbox || !adapters.social.sandbox) throw new Error('Local fixture required')
  const ip = '192.0.2.28'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@studio.example' })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected local registration')
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantName: 'Studio Lamps',
    tenantSlug: 'studio-lamps',
    idempotencyKey: randomUUID(),
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { userId, tenantId, locale: 'en' } : null) })
  async function rpc<T>(name: string, input: unknown = {}) {
    const response = await server.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const body = (await response.json()) as { ok: boolean; data: T }
    if (response.status !== 200 || !body.ok) throw new Error(name + ': ' + JSON.stringify(body))
    return body.data
  }
  return { runtime, tenantId, userId, rpc }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps a retry and a buyer follow-up out of the next-week pillar weights across two channels', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('Local inbox and sandbox receipts only')
  })
  vi.stubGlobal('fetch', external)
  let instant = '2026-12-06T09:00:00Z'
  const { runtime, tenantId, userId, rpc } = await merchant(() => new Date(instant))
  const { catalogFacts, crmInquiries, growthOps } = runtime
  const connect = vi.spyOn(growthOps, 'connectSocialAccount')
  const publish = vi.spyOn(runtime.adapters.social, 'publishPost')
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const draft = await catalogFacts.createCandidateFact({
    tenantId,
    actor: { type: 'USER', id: userId },
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: 'Studio Lamps' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const confirmed = await rpc('facts.confirm', { factId: draft.id, confirmedAtIso: instant })
  const facts = await catalogFacts.readerForTenant(tenantId).confirmedFor('COMPANY', null)
  expect(confirmed).toMatchObject({ confirmed: { id: draft.id, status: 'CONFIRMED', confirmedByUserId: userId } })
  expect(facts).toMatchObject([{ id: draft.id, status: 'CONFIRMED' }])
  const pack = runtime.industryRegistry.get('lighting')
  if (!pack) throw new Error('Lighting pack required')
  const pillars = pack.contentPillars.filter((p) => Object.hasOwn(base, p.code))
  const slots = growthOps.generateWeeklyContentPlan({
    tenantId,
    platforms: ['linkedin', 'facebook'],
    weekStartIso: '2026-12-07T00:00:00Z',
    pillars,
    confirmedFacts: facts,
  })

  // The fixture associates historical post IDs with the plan's channel/pillar pairs.
  // Slots remain PLANNED. There is no automatic attribution or plan write-back.
  const pillarByPost = new Map<string, string>()
  for (const slot of slots) pillarByPost.set(slot.platform + '-' + slot.pillarCode, slot.pillarCode)
  expect(slots).toHaveLength(6)
  expect(pillarByPost.size).toBe(6)
  for (const slot of slots) expect(slot).toMatchObject({ tenantId, sourceFactId: draft.id, status: 'PLANNED' })
  for (const platform of ['linkedin', 'facebook']) {
    expect(
      slots
        .filter((slot) => slot.platform === platform)
        .map((slot) => slot.pillarCode)
        .sort(),
    ).toEqual(Object.keys(base).sort())
  }
  const suite = createMediaStudioAndOpsPanoramaSuite()
  async function read() {
    const rows = await rpc<InquiryRecord[]>('inquiries.list', { includeSpam: false })
    const inquiriesByPillar: Record<string, number> = {}
    for (const row of rows) {
      if (!row.sourceSocialPostId) continue
      const code = pillarByPost.get(row.sourceSocialPostId)
      if (!code) throw new Error('Unexpected post in fixture')
      inquiriesByPillar[code] = (inquiriesByPillar[code] ?? 0) + 1
    }
    const weights = suite.rebalanceNextWeekPillarsFromPerformance({ baseWeightsBps: base, inquiriesByPillar })
    return { rows, inquiriesByPillar, weights }
  }
  instant = '2026-12-13T09:00:00Z'
  function submit(buyer: string, key: string, message: string, sourceSocialPostId?: string) {
    return crmInquiries.submitInquiry({
      tenantId,
      idempotencyKey: key,
      entryKind: 'CONTACT_FORM',
      buyerName: buyer,
      buyerEmail: buyer.toLowerCase() + '@fixture.example',
      message,
      sourceSocialPostId,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '192.0.2.44',
      resolvedCountryCode: 'DE',
    })
  }
  const direct = await submit('Drew', 'direct', 'Please send your current lighting catalogue for our stores.')
  const before = await read()
  expect(before.rows).toMatchObject([{ id: direct.inquiry.id, tenantId, sourceSocialPostId: null }])
  expect(before.inquiriesByPillar).toEqual({})
  expect(before.weights).toEqual({ product_highlights: 4000, application_cases: 3500, factory_strength: 2500 })

  const first = await submit('Anna', 'sample', 'Could we order a sample of this desk lamp for our showroom?', 'linkedin-product_highlights')
  const second = await submit('Ben', 'price', 'Please quote the new lamps with matte white finish.', 'facebook-product_highlights')
  const ask = () => submit('Cara', 'project', 'Which fittings did you use in the gallery installation?', 'linkedin-application_cases')
  const project = await ask()

  async function check(merged: number) {
    const { rows, inquiriesByPillar, weights } = await read()
    expect(rows).toHaveLength(4)
    expect(new Set(rows.map((row) => row.id)).size).toBe(4)
    for (const [id, sourceSocialPostId, mergedSubmissionCount] of [
      [direct.inquiry.id, null, 1],
      [first.inquiry.id, 'linkedin-product_highlights', 1],
      [second.inquiry.id, 'facebook-product_highlights', 1],
      [project.inquiry.id, 'linkedin-application_cases', merged],
    ] as const) {
      expect(rows.find((row) => row.id === id)).toMatchObject({ tenantId, status: 'NEW', sourceSocialPostId, mergedSubmissionCount })
    }
    expect(inquiriesByPillar).toEqual({ product_highlights: 2, application_cases: 1 })
    // Half base, half share of the three attributed conversations. The remaining
    // basis point belongs to application_cases, which has the larger remainder.
    expect(weights).toEqual({ product_highlights: 5333, application_cases: 3417, factory_strength: 1250 })
    expect(Object.values(weights).reduce((sum, n) => sum + n, 0)).toBe(10000)
    return rows
  }
  expect(project.deduplicated).toBe(false)
  const original = await check(1)
  const replay = await ask()
  expect(replay.deduplicated).toBe(true)
  expect(replay.inquiry).toEqual(project.inquiry)
  expect(await check(1)).toStrictEqual(original)
  instant = '2026-12-13T09:01:00Z'
  const extra = await submit('Cara', 'project-note', 'Please include the matching mounting accessories.', 'linkedin-application_cases')
  expect(extra.deduplicated).toBe(false)
  expect(extra.inquiry.id).toBe(project.inquiry.id)
  const updated = await check(2)
  const message = updated.find((row) => row.id === project.inquiry.id)?.message
  expect(message).toContain(project.inquiry.message)
  expect(message).toContain('matching mounting accessories')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  expect(runtime.wallet.listEntries(tenantId)).toEqual([])
  expect(connect).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(external).not.toHaveBeenCalled()
})
