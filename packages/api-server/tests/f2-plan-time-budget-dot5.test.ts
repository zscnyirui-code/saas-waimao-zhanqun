// F2-02/07 + the current-week estimate in F3-10. The caller passes the confirmed
// fact and frequencies into the local calendar. No scheduler, delivery or post.

import { randomUUID } from 'node:crypto'
import { fromMajor } from '@platform/core'
import { createGrowthCalendarAndAnalyticsPro } from '@platform/growth-ops'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

const startMondayIso = '2026-10-19T00:00:00.000Z'
const market = 'America/New_York'
const now = () => new Date('2026-10-19T12:00:00.000Z')
const localClock = new Intl.DateTimeFormat('en-US', { timeZone: market, weekday: 'short', hour: '2-digit', hourCycle: 'h23', minute: '2-digit' })
function wallTime(iso: string) {
  const parts = localClock.formatToParts(new Date(iso))
  const val = (key: string) => parts.find((p) => p.type === key)?.value
  return val('weekday') + ' ' + val('hour') + ':' + val('minute')
}
async function merchant() {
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
  async function rpc(name: string, input: unknown = {}) {
    const response = await server.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/' + name, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    const body = (await response.json()) as { ok: boolean; data: unknown }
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

it('keeps New York weekday hours across fall-back and previews only this week when channels pause and resume', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const external = vi.fn(() => {
    throw new Error('In-process preview only')
  })
  vi.stubGlobal('fetch', external)
  const { runtime, tenantId, userId, rpc } = await merchant()
  const { catalogFacts, wallet } = runtime
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const connect = vi.spyOn(runtime.growthOps, 'connectSocialAccount')
  const publish = vi.spyOn(runtime.adapters.social, 'publishPost')
  const checkout = vi.spyOn(runtime.adapters.payment, 'createHostedCheckout')
  const draft = await catalogFacts.createCandidateFact({
    tenantId,
    actor: { type: 'USER', id: userId },
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: 'Studio Lamps' },
    sourceKind: 'MERCHANT_INPUT',
  })
  expect(draft.status).toBe('DRAFT')
  const confirmation = await rpc('facts.confirm', { factId: draft.id, confirmedAtIso: now().toISOString() })
  const facts = await catalogFacts.readerForTenant(tenantId).confirmedFor('COMPANY', null)
  expect(confirmation).toMatchObject({ confirmed: { id: draft.id, status: 'CONFIRMED', confirmedByUserId: userId } })
  expect(facts).toMatchObject([{ id: draft.id, status: 'CONFIRMED', value: { t: 'text', text: 'Studio Lamps' } }])
  const calendar = createGrowthCalendarAndAnalyticsPro({ now, audit: runtime.growthOps.auditLedger })
  // Only a synthetic opening row in the in-memory ledger; no checkout or payment adapter.
  await wallet.topup({ tenantId, amount: fromMajor('10.00', 'USD'), channel: 'STRIPE', idempotencyKey: randomUUID() })
  const opening = await rpc('wallet.getSnapshot')
  const entries = structuredClone(wallet.listEntries(tenantId))
  function preview(linkedin: number, facebook: number) {
    return calendar.generateFourWeekRollingCalendar({
      tenantId,
      startMondayIso,
      targetMarketTimezone: market,
      storefrontBaseUrl: 'https://studio-lamps.example',
      platformFrequenciesPerWeek: { linkedin, facebook },
      products: [],
      companyConfirmedFacts: facts,
    })
  }
  expect(opening).toMatchObject({ exists: true, currency: 'USD', availableMicros: 10_000_000, activeHoldMicros: 0 })
  expect(entries).toHaveLength(1)

  // Independent UTC anchors on both sides of the 2026-11-01 New York clock change.
  // A zone label alone would not catch a one-hour shift in every following post.
  const mondayMornings = ['2026-10-19T13:00:00.000Z', '2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z', '2026-11-09T14:00:00.000Z']
  async function check(linkedin: number, facebook: number, estimate: number, usd: string) {
    const { slots, mondayPreviewDigest: digest } = preview(linkedin, facebook)
    const count = linkedin + facebook
    expect(slots).toHaveLength(count * 4)
    expect(new Set(slots.map((s) => s.slotId)).size).toBe(count * 4)
    for (const [week, monday] of mondayMornings.entries()) {
      const rows = slots.filter((s) => s.weekIndex === week)
      expect(rows).toHaveLength(count)
      const localTimes = (platform: string) => rows.filter((s) => s.platform === platform).map((s) => wallTime(s.scheduledAtIso))
      expect(localTimes('linkedin')).toEqual(linkedin ? ['Mon 09:00', 'Thu 09:17'] : [])
      expect(localTimes('facebook')).toEqual(facebook ? ['Mon 10:13', 'Wed 10:30', 'Fri 10:47'] : [])
      if (count) expect(rows[0]?.scheduledAtIso).toBe(monday)
      for (const row of rows) {
        expect(row).toMatchObject({ tenantId, targetTimezone: market, sourceFactId: draft.id, status: 'PLANNED' })
        const offset = Date.parse(row.scheduledAtIso) - Date.parse(monday)
        expect(offset).toBeGreaterThanOrEqual(0)
        expect(offset).toBeLessThan(5 * 86_400_000)
      }
    }
    expect(digest.weekStartIso).toBe(startMondayIso)
    expect(digest.upcomingPostCount).toBe(slots.filter((s) => s.weekIndex === 0).length)
    expect(digest.estimatedWalletMicrosUsd).toBe(estimate)
    expect(digest.summaryZh).toContain(' ' + count + ' 条社媒帖子')
    expect(digest.summaryEn).toContain(' ' + count + ' social posts')
    for (const text of [digest.summaryZh, digest.summaryEn]) {
      expect(text).toContain('2026-10-19')
      expect(text).toContain(market)
      expect(text).toContain('$' + usd + ' USD')
    }
    expect(await rpc('wallet.getSnapshot')).toStrictEqual(opening)
    expect(wallet.listEntries(tenantId)).toStrictEqual(entries)
    return digest
  }

  const full = await check(2, 3, 125_000, '0.125')
  await check(2, 0, 50_000, '0.050')
  await check(0, 0, 0, '0.000')
  expect(await check(2, 3, 125_000, '0.125')).toStrictEqual(full)
  expect(calendar.listPublishProvenance(tenantId)).toEqual([])
  expect(connect).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(checkout).not.toHaveBeenCalled()
  expect(external).not.toHaveBeenCalled()
})
