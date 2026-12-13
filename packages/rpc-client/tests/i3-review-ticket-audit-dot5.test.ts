// I1-09 / I3-01,02,03,06. Local decisions, sessions and ledger only.
// The global journal orders these serial calls; no shared request ID is assumed.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { fromMajor, type StaffRole } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('两商户先后补充说明，逆序复核：每次案件决定与本店工单逐笔相连，另一店的审计不变', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only local RPC requests expected')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T06:00:00.000Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.kyb.sandbox).toBe(true)
  expect(adapters.mail.sandbox).toBe(true)
  const audit = growthOps.auditLedger
  const owners = new Map<string, SessionResolverResult>()
  const staff = new Map<string, { staffId: string; staffRole: StaffRole }>()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (id) => owners.get(id) ?? null,
    resolveOpsStaffSession: (id) => staff.get(id) ?? null,
  })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [...owners.values()].map((x) => x.tenantId) }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })

  async function merchant(label: string) {
    const ip = '192.0.2.42'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    if (!otp.codeForLocalDevOnly) throw new Error('Local registration expected')
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      userId: randomUUID(),
      tenantName: 'Fixture ' + label,
      tenantSlug: 'audit-' + label,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      idempotencyKey: 'register-' + label,
    })
    const tenantId = tenant.id
    // Seed the runtime's in-memory wallet directly. No payment adapter or callback.
    await runtime.wallet.topup({ tenantId, amount: fromMajor('20.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'balance-' + label })
    tenancy.markFirstTopupCompleted(tenantId)
    const key = randomUUID()
    owners.set(key, { tenantId, userId: owner.userId })
    const admin = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => key,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
    const proof = 'fixture/document/' + label
    const submission = await admin.call<{ id: string }>('kyb.submitCase', {
      registrationCountry: 'MY',
      registrationNumber: 'fixture-' + label,
      legalName: 'Example ' + label,
      legalRepresentative: 'Fixture Owner',
      registeredAddress: 'Test Studio',
      operatingAddress: 'Test Studio',
      beneficialOwners: [{ name: 'Fixture Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
      documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: proof, retainUntilIso: '2033-05-01T00:00:00Z' }],
      domainOrCorporateEmailVerified: false,
      idempotencyKey: 'first-review',
    })
    expect(submission).toMatchObject({ tenantId, status: 'NEEDS_SUPPLEMENT', appealUsed: false })
    const caseId = submission.id
    const supplementNote = 'Fixture clarification for ' + label
    const appeal = await admin.call('kyb.appealCase', { caseId, supplementNote })
    expect(appeal).toMatchObject({ tenantId, id: caseId, status: 'APPEALED', appealUsed: true })
    const history = () => audit.queryForTenant(tenantId)
    expect(history().filter((x) => x.targetId === caseId)).toMatchObject([
      { actorKind: 'USER', actorId: owner.userId, action: 'kyb.submitted' },
      { actorKind: 'USER', actorId: owner.userId, action: 'kyb.appealed', safeMetadata: { hasSupplementNote: true } },
    ])
    return { tenantId, caseId, history, proof, supplementNote, trust: () => tenancy.getTenant(tenantId)?.trustLevel }
  }

  const a = await merchant('amber')
  const b = await merchant('blue')
  expect(a.tenantId).not.toBe(b.tenantId)
  expect(a.caseId).not.toBe(b.caseId)
  expect([a.trust(), b.trust()]).toEqual(['T0', 'T0'])
  const mail = vi.spyOn(adapters.mail, 'sendMail')

  // Both reviewers decide at the same timestamp. Match by identity and target, not time alone.
  async function review(
    shop: typeof a,
    other: typeof a,
    staffRole: 'REVIEWER' | 'OPERATIONS',
    decision: 'APPROVE_T1' | 'REJECT',
    ticketId: string,
    reason: string,
  ) {
    const key = randomUUID()
    const staffId = randomUUID()
    staff.set(key, { staffId, staffRole })
    const ops = createOpsRpcClient({ baseUrl: 'https://ops.example.test', getBearerToken: () => key, fetchImpl: (req) => apiServer.handleOpsFetch(req) })
    const { tenantId, caseId } = shop
    const before = structuredClone(audit.allRecordsReadonly())
    const prior = structuredClone(shop.history())
    const untouched = structuredClone(other.history())
    const granted = decision === 'APPROVE_T1'
    const result = await ops.call('ops.reviewKybCase', { tenantId, caseId, decision }, { ticketId, reason })
    expect(result).toMatchObject({
      tenantId,
      id: caseId,
      status: granted ? 'APPROVED' : 'REJECTED',
      appealUsed: true,
      rejectionReason: granted ? null : reason,
    })
    const trustLevel = granted ? 'T1' : 'T0'
    expect(shop.trust()).toBe(trustLevel)
    const all = audit.allRecordsReadonly()
    expect(all.slice(0, before.length)).toEqual(before)
    const added = all.slice(before.length)
    expect(added).toHaveLength(2)
    const [reviewed, receipt] = added
    const common = { tenantId, actorKind: 'STAFF', actorId: staffId, createdAtIso: now().toISOString() }
    expect(reviewed).toMatchObject({
      ...common,
      seq: before.length + 1,
      prevHash: before.at(-1)?.entryHash,
      action: granted ? 'kyb.reviewed.approve_t1' : 'kyb.reviewed.reject',
      targetType: 'kyb_case',
      targetId: caseId,
      safeMetadata: { staffRole, decision, reason, trustLevel },
    })
    expect(receipt).toMatchObject({
      ...common,
      seq: before.length + 2,
      prevHash: reviewed?.entryHash,
      action: 'staff.cross_tenant.ops.reviewKybCase',
      targetType: 'TENANT',
      targetId: tenantId,
      safeMetadata: { staffRole, ticketId, reason, action: 'ops.reviewKybCase' },
    })
    expect(receipt?.id).not.toBe(reviewed?.id)
    expect(shop.history()).toEqual([...prior, ...added])
    expect(other.history()).toEqual(untouched)
    return ops
  }

  await review(b, a, 'OPERATIONS', 'REJECT', 'CASE-B', 'Fixture details incomplete')
  const reviewer = await review(a, b, 'REVIEWER', 'APPROVE_T1', 'CASE-A', 'Fixture details confirmed')
  expect([a.trust(), b.trust()]).toEqual(['T1', 'T0'])
  const records = structuredClone(audit.allRecordsReadonly())
  for (const shop of [a, b]) {
    expect(shop.history()).toEqual(records.filter((r) => r.tenantId === shop.tenantId))
    expect(JSON.stringify(records)).not.toContain(shop.proof)
    expect(JSON.stringify(records)).not.toContain(shop.supplementNote)
  }
  for (const ticketId of ['CHECK-A', 'CHECK-B']) {
    const checked = await reviewer.call('ops.verifyAuditChain', {}, { ticketId, reason: 'Check local review journal' })
    expect(checked).toEqual({ intact: true, valid: true, brokenAtSeq: null, totalRecords: records.length })
    expect(audit.allRecordsReadonly()).toEqual(records)
  }
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
