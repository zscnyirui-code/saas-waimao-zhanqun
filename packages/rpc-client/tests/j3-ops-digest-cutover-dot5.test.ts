// J3 × I3-01/03: compare the actual Ops responses with the in-memory journal.
// No external scheduler, payment operation, notification or write-once storage.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler, type JobExecutionOutcome, SCHEDULED_JOB_KEYS } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('运营巡检跨 UTC 日界：摘要包含前序隔离故障，不计自身回执；恢复后不重写昨日', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('in-process requests only')
  })
  vi.stubGlobal('fetch', network)
  const boundary = Date.parse('2027-01-01T00:00:00.000Z')
  let clock = boundary - 1
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.40'
  const login = await tenancy.requestLoginOtp({ email: 'owner@lights.example', ip })
  if (!login.codeForLocalDevOnly) throw new Error('Expected local sign-up')
  const { tenant } = await tenancy.registerWithOtp({
    challengeId: login.challengeId,
    code: login.codeForLocalDevOnly,
    userId: randomUUID(),
    ip,
    tenantName: 'Example Lights',
    tenantSlug: 'digest-lights',
    idempotencyKey: 'fixture-digest',
  })
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const audit = growthOps.auditLedger
  expect(audit.queryForTenant(tenant.id).length).toBeGreaterThan(0)
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [tenant.id] })
  const session = randomUUID()
  const staff = { staffId: randomUUID(), staffRole: 'OPERATIONS' } as const
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: () => null, resolveOpsStaffSession: (id) => (id === session ? staff : null) })
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    scheduler,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const ops = createOpsRpcClient({
    baseUrl: 'https://ops.platform.local',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleOpsFetch(request),
  })
  const ticket = { ticketId: 'OPS-2026-1031', reason: 'Verify local audit digest across midnight' }
  const beforeDigest = 'ONBOARDING_CHURN_REMINDER'
  const digestKey = 'DAILY_LEDGER_AND_AUDIT_DIGEST'
  let failOnce = true
  scheduler.registerCustomJobHook(beforeDigest, () => {
    if (failOnce) {
      failOnce = false
      throw new Error('synthetic reminder interruption')
    }
  })

  async function sweep(day: string, isolated: boolean) {
    const before = audit.allRecordsReadonly()
    const jobs = await ops.call<readonly JobExecutionOutcome[]>('ops.runSchedulerSweep', {}, ticket)
    expect(jobs.map((j) => j.jobKey)).toEqual(SCHEDULED_JOB_KEYS)
    for (const job of jobs) {
      expect(job.status, job.jobKey).toBe(isolated && job.jobKey === beforeDigest ? 'FAILED_ISOLATED' : 'SUCCEEDED')
    }
    const journal = audit.allRecordsReadonly()
    expect(journal.slice(0, before.length)).toEqual(before)
    const entries = journal.slice(before.length).filter((row) => row.targetType === 'scheduled_job')
    expect(entries.map((row) => row.targetId)).toEqual(SCHEDULED_JOB_KEYS)
    const receipt = entries.at(-1)
    if (!receipt || receipt.targetId !== digestKey) throw new Error('Expected a final digest receipt')
    const preceding = entries.at(-2)
    expect(preceding).toMatchObject({
      action: isolated ? 'scheduler.job_failed_isolated' : 'scheduler.job_succeeded',
      targetId: beforeDigest,
      createdAtIso: now().toISOString(),
    })

    // The digest is sampled just before its own success record links to that tip.
    const sample = journal.filter((row) => row.seq < receipt.seq)
    const today = sample.filter((row) => row.createdAtIso.slice(0, 10) === day)
    const expected = {
      date: day,
      auditCount: today.length,
      tipHash: today.at(-1)?.entryHash,
      totalAuditRecords: sample.length,
      chainIntact: true,
      walletOk: true,
    }
    expect(expected.tipHash).toMatch(/^[a-f0-9]{64}$/)
    expect(expected.tipHash).toBe(preceding?.entryHash)
    expect(jobs.at(-1)?.summary).toMatchObject(expected)
    expect(receipt).toMatchObject({
      action: 'scheduler.job_succeeded',
      createdAtIso: now().toISOString(),
      prevHash: expected.tipHash,
      safeMetadata: { summary: expected },
    })

    const after = audit.exportDailyDigest(day)
    expect(after).toEqual({ date: day, count: today.length + 1, tipHash: receipt.entryHash })
    expect(await ops.call('ops.verifyAuditChain', {}, ticket)).toEqual({
      valid: true,
      intact: true,
      brokenAtSeq: null,
      totalRecords: journal.length,
    })
    return after
  }

  const yesterday = await sweep('2026-12-31', true)
  const failed = scheduler.listDeadLetters()
  expect(failed).toMatchObject([{ jobKey: beforeDigest, occurredAtIso: '2026-12-31T23:59:59.999Z' }])
  clock = boundary
  const midnight = await sweep('2027-01-01', false)
  expect(midnight.count).toBe(8)
  expect(audit.allRecordsReadonly().find((row) => row.createdAtIso === now().toISOString())?.prevHash).toBe(yesterday.tipHash)
  clock += 5 * 60_000
  expect((await sweep('2027-01-01', false)).count).toBe(16)
  expect(audit.exportDailyDigest('2026-12-31')).toEqual(yesterday)
  expect(scheduler.listDeadLetters()).toEqual(failed)
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
