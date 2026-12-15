// F2-02/04: a nonexistent input date must not become next month's first scheduled slot.
// Only the existing local planner runs: no social account, delivery, model or scheduler job.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { LedgerFactEntry } from '@platform/catalog-facts'
import { AppError, type FactRecord } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { createSocialAndAnalyticsState } from '@platform/growth-ops/social-and-analytics'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

const now = () => new Date('2026-01-05T00:00:00Z')
const valid = '2027-03-01T00:00:00Z'
const invalid = { httpStatus: 400, code: 'invalid_input' }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function planner() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = new Error('No external actions in calendar tests')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, growthOps, tenancy } = runtime
  expect(adapters.profile === 'local' && adapters.mail.sandbox && adapters.social.sandbox).toBe(true)
  const publish = vi.spyOn(adapters.social, 'publishPost').mockRejectedValue(offline)
  const send = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(offline)
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  const ip = '192.0.2.102'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'planner@calendar.example.invalid' })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: randomUUID(),
    tenantName: 'Calendar fixture',
    tenantSlug: 'calendar-fixture',
    idempotencyKey: 'calendar-setup',
  })
  const session = randomUUID()
  const tenantId = tenant.id
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { tenantId, userId: owner.userId } : null) })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://calendar.example.invalid',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  const fact = await client.call<LedgerFactEntry>('facts.createDraft', {
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: tenant.name },
    sourceKind: 'MERCHANT_INPUT',
  })
  await client.call('facts.confirm', { factId: fact.id, confirmedAtIso: now().toISOString() })
  const pillars = runtime.industryRegistry.get('lighting')?.contentPillars.filter((p) => p.code === 'factory_strength')
  expect(pillars).toHaveLength(1)
  return async (weekStartIso: string, idempotencyKey?: string) => {
    try {
      const slots = await client.call<readonly PlannedSocialSlot[]>(
        'social.generatePlan',
        { platforms: ['linkedin'], pillars, weekStartIso },
        { idempotencyKey },
      )
      expect(slots).toHaveLength(1)
      expect(slots[0]).toMatchObject({ tenantId, sourceFactId: fact.id, platform: 'linkedin', status: 'PLANNED' })
      return slots
    } finally {
      for (const action of [network, publish, send, invoke]) expect(action).not.toHaveBeenCalled()
    }
  }
}

it.each(['2027-02-29T00:00:00Z', '2026-02-30', '2026-04-31T22:30:00-10:00', '2100-02-29T00:15:00+14:00'])(
  'rejects nonexistent calendar day %s through the registered planning RPC',
  async (input) => {
    const plan = await planner()
    await expect(plan(input)).rejects.toMatchObject(invalid)
  },
)

it.each([
  ['2044-02-29', '2044-02-29T09:00:00.000Z'],
  ['2044-02-29T00:00:00+14:00', '2044-02-28T19:00:00.000Z'],
  ['2044-02-29T23:30:00-11:00', '2044-03-01T19:30:00.000Z'],
  [' 2027-03-01T00:00:00.125Z ', '2027-03-01T09:00:00.125Z'],
])('preserves the original scheduling instant for valid %s', async (input, expected) => {
  const plan = await planner()
  const [slot] = await plan(input)
  expect(slot?.scheduledAtIso).toBe(expected)
})

it('retains the existing parse-error response', async () => {
  const plan = await planner()
  await expect(plan('not-a-date')).rejects.toMatchObject(invalid)
})

it('a rejected date does not reserve the key; the corrected creation is replayable', async () => {
  const plan = await planner()
  const key = 'calendar-correction'
  await expect(plan('2027-02-29T00:00:00Z', key)).rejects.toMatchObject(invalid)
  const first = await plan(valid, key)
  expect(first[0]?.scheduledAtIso).toBe('2027-03-01T09:00:00.000Z')
  expect(await plan(valid, key)).toStrictEqual(first)
})

// The local planner has no slot listing API. Count only its private test-fixture slots at disposal.
it('leaves an existing slot alone and appends none for invalid dates', () => {
  const state = createSocialAndAnalyticsState(now)
  const source: FactRecord = {
    id: randomUUID(),
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'company_name',
    value: { t: 'text', text: 'Calendar fixture' },
    status: 'CONFIRMED',
    validUntil: null,
    riskLevel: 'LOW',
  }
  const tenantId = randomUUID()
  const plan = (weekStartIso: string) =>
    state.generateWeeklyContentPlan({
      tenantId,
      platforms: ['linkedin'],
      pillars: [{ code: 'factory_strength', labels: { en: 'Factory', 'zh-CN': '工厂' } }],
      weekStartIso,
      confirmedFacts: [source],
    })
  const first = plan(valid)
  expect(first).toHaveLength(1)
  const attempts = ['2027-02-29T12:00:00Z', '2026-04-31'].map((input) => {
    try {
      plan(input)
      return 'accepted'
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      return error.code
    }
  })
  expect({ count: state.cancelAllPlannedSlotsForTenant(tenantId), attempts }).toEqual({ count: 1, attempts: ['invalid_input', 'invalid_input'] })
})
