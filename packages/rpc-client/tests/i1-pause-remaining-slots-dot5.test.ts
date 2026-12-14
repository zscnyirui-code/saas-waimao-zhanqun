// I1-03/09 × F1-06 × F2-02/04. A completed creation receipt is not live
// inventory. All scheduling and handoff happens on one in-memory server.
// Local channel records only: no provider account, post, deployment or dual approval.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import type { LedgerFactEntry } from '@platform/catalog-facts'
import type { StaffRole } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { PlannedSocialSlot } from '@platform/growth-ops'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('先撤单渠道、再由运营暂停：只撤剩余排期，取回原创建回执不恢复排期，另一店未变', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = new Error('Local schedule fixture only')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const now = () => new Date('2026-12-14T01:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { growthOps, adapters, tenancy } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox && adapters.social.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(offline)
  const publish = vi.spyOn(adapters.social, 'publishPost').mockRejectedValue(offline)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(offline)
  const generated = vi.spyOn(growthOps, 'generateWeeklyContentPlan')
  const audit = growthOps.auditLedger
  const owners = new Map<string, SessionResolverResult>()
  const agents = new Map<string, { staffId: string; staffRole: StaffRole }>()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (id) => owners.get(id) ?? null,
    resolveOpsStaffSession: (id) => agents.get(id) ?? null,
  })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [...owners.values()].map((s) => s.tenantId) }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const pillars = runtime.industryRegistry.get('lighting')?.contentPillars.filter((p) => p.code === 'factory_strength' || p.code === 'product_highlights')
  expect(pillars).toHaveLength(2)
  const platforms = ['linkedin', 'facebook'] as const
  async function shop(label: string) {
    const ip = '192.0.2.9'
    const challenge = await tenancy.requestLoginOtp({ email: label + '@studio.example.test', ip })
    if (!challenge.codeForLocalDevOnly) throw new Error('Local fixture required')
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly,
      userId: randomUUID(),
      tenantSlug: 'fixture-' + label,
      tenantName: 'Studio ' + label,
      idempotencyKey: 'create-' + label,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    owners.set(session, { tenantId, userId: owner.userId })
    const admin = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => session,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
    const fact = await admin.call<LedgerFactEntry>('facts.createDraft', {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: tenant.name },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(await admin.call('facts.confirm', { factId: fact.id, confirmedAtIso: now().toISOString() })).toMatchObject({
      confirmed: { id: fact.id, tenantId, status: 'CONFIRMED', confirmedByUserId: owner.userId },
    })
    // Bookkeeping in growth-ops, not an OAuth call. No disconnect RPC is assumed.
    const accounts = platforms.map((platform) =>
      growthOps.connectSocialAccount({
        tenantId,
        platform,
        handle: 'fixture-' + label + '-' + platform,
        tokenExpiresAtIso: '2027-06-14T00:00:00Z',
      }),
    )
    function disconnect(platform: (typeof platforms)[number]) {
      const channel = accounts.find((c) => c.platform === platform)
      if (!channel) throw new Error('Missing fixture channel')
      return growthOps.disconnectSocialAccount(tenantId, channel.id).cancelledPlannedPosts
    }
    const plan = () =>
      admin.call<readonly PlannedSocialSlot[]>(
        'social.generatePlan',
        { weekStartIso: '2026-12-21T00:00:00Z', platforms, pillars },
        { idempotencyKey: 'shared-week-one' },
      )
    const receipt = await plan()
    expect(receipt).toHaveLength(4)
    for (const platform of platforms) {
      const items = receipt.filter((s) => s.platform === platform)
      expect(items).toHaveLength(2)
      for (const row of items) expect(row).toMatchObject({ tenantId, sourceFactId: fact.id, status: 'PLANNED' })
    }
    return { tenantId, plan, receipt, disconnect }
  }

  const a = await shop('amber')
  const b = await shop('teal')
  expect(new Set([...a.receipt, ...b.receipt].map((s) => s.slotId)).size).toBe(8)
  const beforeB = structuredClone(audit.queryForTenant(b.tenantId))
  const { tenantId } = a
  async function pause(staffRole: 'OPERATIONS' | 'REVIEWER', ticketId: string, reason: string, cancelledSlots: number) {
    const session = randomUUID()
    const staffId = randomUUID()
    agents.set(session, { staffId, staffRole })
    const client = createOpsRpcClient({ baseUrl: 'https://ops.example.test', getBearerToken: () => session, fetchImpl: (req) => apiServer.handleOpsFetch(req) })
    const before = audit.allRecordsReadonly().length
    const result = await client.call('ops.emergencyFreezeTenant', { tenantId }, { ticketId, reason })
    expect(result).toStrictEqual({ siteFrozen: true, automationsPaused: true, cancelledSlots })
    const pair = audit.allRecordsReadonly().slice(before)
    const target = { tenantId, targetId: tenantId, targetType: 'TENANT', actorKind: 'STAFF', actorId: staffId }
    expect(pair).toMatchObject([
      { ...target, action: 'tenant.emergency_freeze', safeMetadata: { staffRole, reason, cancelledSlots } },
      { ...target, action: 'staff.cross_tenant.ops.emergencyFreezeTenant', safeMetadata: { staffRole, reason, ticketId } },
    ])
    expect(pair[1]?.prevHash).toBe(pair[0]?.entryHash)
    return client
  }

  expect(a.disconnect('linkedin')).toBe(2)
  await pause('OPERATIONS', 'FIX-OPS-A', 'Pause remaining fixture schedule', 2)
  expect(growthOps.isTenantEmergencyFrozen(a.tenantId)).toBe(true)
  // The original four PLANNED snapshots describe creation only. A distinct
  // operator repeats the normal pause action, not a read-only query or a
  // replay of the first operator's response. Nothing is left to cancel.
  expect(await a.plan()).toStrictEqual(a.receipt)
  const reviewer = await pause('REVIEWER', 'FIX-OPS-B', 'Continue fixture pause after shift change', 0)
  expect(a.disconnect('facebook')).toBe(0)
  expect(growthOps.isTenantEmergencyFrozen(b.tenantId)).toBe(false)
  expect(await b.plan()).toStrictEqual(b.receipt)
  expect(generated).toHaveBeenCalledTimes(2)
  expect(audit.queryForTenant(b.tenantId)).toStrictEqual(beforeB)
  // End-of-test control: observe both still-live channel counts independently.
  expect(b.disconnect('linkedin')).toBe(2)
  expect(b.disconnect('facebook')).toBe(2)
  const check = await reviewer.call('ops.verifyAuditChain', {}, { ticketId: 'FIX-OPS-C', reason: 'Verify local handoff journal' })
  expect(check).toMatchObject({ intact: true, valid: true, brokenAtSeq: null, totalRecords: audit.allRecordsReadonly().length })
  for (const effect of [network, mail, publish, model]) expect(effect).not.toHaveBeenCalled()
})
