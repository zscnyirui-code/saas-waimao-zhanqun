// I5-04, I3-01/02/06. Synthetic ticket lifecycle only: no export, deletion, external mail or legal deadline inference.
// The admin route opens tickets; completion is a service API, not an Ops RPC. All times use UTC+08:00 as the input offset.
import { createHash, randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { fromMajor } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import type { ComplianceDsrTicket } from '@platform/growth-ops'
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

it('同一请求人向两店各提两类工单：按 30 天跨闰月计时，交错结单与重试后回执逐单可核', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only local RPC requests expected')
  })
  vi.stubGlobal('fetch', network)
  let clock = '2028-01-30T22:00:00+08:00'
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const audit = growthOps.auditLedger
  const owners = new Map<string, SessionResolverResult>()
  const staffKey = randomUUID()
  const staffId = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => owners.get(key) ?? null,
    resolveOpsStaffSession: (key) => (key === staffKey ? { staffId, staffRole: 'OPERATIONS' } : null),
  })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [...owners.values()].map((x) => x.tenantId) }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const ops = createOpsRpcClient({ baseUrl: 'https://ops.example.test', getBearerToken: () => staffKey, fetchImpl: (req) => apiServer.handleOpsFetch(req) })

  async function merchant(label: string) {
    const ip = '192.0.2.41'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    if (!otp.codeForLocalDevOnly) throw new Error('Local registration expected')
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      userId: randomUUID(),
      tenantName: 'Dsr ' + label,
      tenantSlug: 'dsr-' + label,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      idempotencyKey: 'register-' + label,
    })
    const tenantId = tenant.id
    // Existing in-memory fixture ledger only. No billing workflow or payment provider.
    await runtime.wallet.topup({ tenantId, amount: fromMajor('20.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'balance-' + label })
    tenancy.markFirstTopupCompleted(tenantId)
    const key = randomUUID()
    owners.set(key, { tenantId, userId: owner.userId, timeZone: 'Asia/Kuala_Lumpur' })
    const admin = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => key,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
    return { tenantId, admin }
  }
  const a = await merchant('amber')
  const b = await merchant('blue')
  expect(a.tenantId).not.toBe(b.tenantId)
  const requesterEmail = 'catalog-buyer@example.test'
  const requesterEmailHash = createHash('sha256').update(requesterEmail).digest('hex')

  async function open(shop: typeof a, kind: ComplianceDsrTicket['kind'], nowIso: string, dueAtIso: string) {
    clock = nowIso
    const ticket = await shop.admin.call<ComplianceDsrTicket>('compliance.openTicket', { kind, requesterEmail, nowIso })
    expect(ticket).toEqual({ id: expect.any(String), tenantId: shop.tenantId, kind, status: 'OPEN', requesterEmailHash, dueAtIso })
    expect(ticket.id.length).toBeGreaterThan(0)
    expect(JSON.stringify(ticket)).not.toContain(requesterEmail)
    return ticket
  }

  // Two identical requests apart from the merchant; a day-of-month shortcut would misdate the later tickets.
  const ax = await open(a, 'DATA_EXPORT', '2028-01-30T23:55:00+08:00', '2028-02-29T15:55:00.000Z')
  const bx = await open(b, 'DATA_EXPORT', '2028-01-30T23:55:00+08:00', '2028-02-29T15:55:00.000Z')
  const ae = await open(a, 'DATA_ERASURE', '2028-01-31T00:15:00+08:00', '2028-02-29T16:15:00.000Z')
  const be = await open(b, 'DATA_ERASURE', '2028-02-01T08:05:00+08:00', '2028-03-02T00:05:00.000Z')
  const opened = [ax, bx, ae, be]
  expect(new Set(opened.map((t) => t.id)).size).toBe(4)
  const action = 'compliance.dsr_completed'
  const history = (tenantId: string) => audit.queryForTenant(tenantId).filter((r) => r.action === action)
  const initial = structuredClone(audit.allRecordsReadonly())
  expect(initial.filter((r) => r.action === action)).toEqual([])

  function finish(ticket: ComplianceDsrTicket) {
    const done = growthOps.completeComplianceTicket(ticket.tenantId, ticket.id)
    expect(done).toEqual({ ...ticket, status: 'COMPLETED' })
  }

  // Cross the ledger's UTC day boundary during the same local morning. Retry one of yesterday's completions after midnight UTC.
  clock = '2028-02-29T07:59:58+08:00'
  finish(be)
  finish(ax)
  const firstDay = structuredClone(audit.allRecordsReadonly())
  expect(firstDay.length).toBe(initial.length + 2)
  const digest = audit.exportDailyDigest('2028-02-28')
  expect(digest).toEqual({ date: '2028-02-28', count: 2, tipHash: firstDay.at(-1)?.entryHash })
  clock = '2028-02-29T08:00:04+08:00'
  finish(be)
  expect(audit.allRecordsReadonly()).toEqual(firstDay)
  finish(bx)
  finish(ae)
  const all = structuredClone(audit.allRecordsReadonly())
  expect(all.slice(0, firstDay.length)).toEqual(firstDay)
  expect(all.slice(0, initial.length)).toEqual(initial)
  const completed = all.slice(initial.length)
  expect(completed).toHaveLength(4)
  for (const [index, t] of [be, ax, bx, ae].entries()) {
    const seq = initial.length + index + 1
    expect(completed[index]).toMatchObject({
      seq,
      prevHash: all[seq - 2]?.entryHash,
      tenantId: t.tenantId,
      actorKind: 'SYSTEM',
      action,
      targetType: 'COMPLIANCE_TICKET',
      targetId: t.id,
      createdAtIso: index < 2 ? '2028-02-28T23:59:58.000Z' : '2028-02-29T00:00:04.000Z',
      safeMetadata: { kind: t.kind, dueAtIso: t.dueAtIso, requesterEmailHash: '[REDACTED]' },
    })
  }
  expect(history(a.tenantId).map((r) => r.targetId)).toEqual([ax.id, ae.id])
  expect(history(b.tenantId).map((r) => r.targetId)).toEqual([be.id, bx.id])
  expect(JSON.stringify(all)).not.toContain(requesterEmail)
  expect(JSON.stringify(completed)).not.toContain(requesterEmailHash)

  // Reissuing a completion returns its original deadline, without appending another receipt.
  for (const t of opened) finish(t)
  expect(audit.exportDailyDigest('2028-02-28')).toEqual(digest)
  expect(audit.exportDailyDigest('2028-02-29')).toEqual({ date: '2028-02-29', count: 2, tipHash: all.at(-1)?.entryHash })
  const check = await ops.call('ops.verifyAuditChain', {}, { ticketId: 'DSR-CHECK', reason: 'Verify local ticket journal' })
  expect(check).toEqual({ valid: true, intact: true, totalRecords: all.length, brokenAtSeq: null })
  expect(audit.allRecordsReadonly()).toEqual(all)
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
