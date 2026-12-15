// J5-08: a match is scoped to recorded mappings, not the full provisioning request.
// New readers share only the local database and the same in-process adapter suite.
import { randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgOssGovernanceService, type TenantMappingRecord } from '../src/index.ts'

const systems = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami']

it('八份对账匹配不代表开户完成：接班后同号补回丢失的 Umami 回执，再独立核对九份映射', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const network = vi.fn(() => {
    throw new Error('local fixtures only')
  })
  try {
    vi.stubGlobal('fetch', network)
    vi.stubEnv('APP_PROFILE', 'local')
    const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(32).toString('hex') })
    const builtin = [suite.auth, suite.modelGateway, suite.billing, suite.notification, suite.inbox, suite.workflow, suite.analytics, suite.observability]
    for (const adapter of builtin) expect(adapter.impl).toBe('builtin')
    expect(suite.payment.impl).toBe('sandbox')

    const tenantId = randomUUID()
    const requestId = randomUUID()
    const staff = { staffId: randomUUID(), reason: '合成开户进度交接核对' }
    const service = (entry: 'worker' | 'ops') => createPgOssGovernanceService({ db: createEntryDb(fixture.appDriver, entry), suite })
    const inspect = createEntryDb(fixture.appDriver, 'ops')
    await inspect.asPlatform(staff, async (tx) => {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'handoff@example.test','Fixture')", [staff.staffId])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staff.staffId])
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES ($1,'j5-handoff','Fixture','样例','MY','lighting','1.0')",
        [tenantId],
      )
    })
    const registry = await service('ops').seedComponentRegistry(staff)
    expect([...registry.adoptedSystems].sort()).toEqual(systems)
    const mappings = () => service('ops').listTenantMappings(staff, tenantId)
    const ctx = (workflowKey: string) => ({ workflowKey, tenantId, runId: randomUUID() })
    const provision = () => service('worker').provisionTenantSystems(ctx('j5.provision'), { tenantId, requestId })
    const journal = () =>
      inspect.asPlatform(
        staff,
        async (tx) =>
          (
            await tx.query(
              `SELECT id, action, metadata FROM audit_log
        WHERE tenant_id=$1 AND action IN ('j5.tenant.provisioned','j5.tenant.reconciled') ORDER BY id`,
              [tenantId],
            )
          ).rows,
      )
    const steps = (id: string) =>
      inspect.asPlatform(
        staff,
        async (tx) =>
          (
            await tx.query<{ id: string; system: string }>(
              `SELECT id, system, action, status, attempts, external_ref, result FROM provision_run
        WHERE tenant_id=$1 AND request_id=$2 ORDER BY system`,
              [tenantId, id],
            )
          ).rows,
      )

    // Lose one acknowledgement AFTER the actual builtin has created its synthetic organization.
    const create = suite.analytics.provisionTenant.bind(suite.analytics)
    let originalId = ''
    const umami = vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (tenant, key) => {
      originalId = (await create(tenant, key)).externalOrgId
      throw new Error('Fixture acknowledgement interrupted')
    })
    const partial = await provision()
    expect(originalId).not.toBe('')
    expect(await suite.analytics.hasAnyTenantData(tenantId)).toBe(true)
    expect(partial.completed).toBe(false)
    expect(partial.steps.filter((s) => s.status === 'FAILED').map((s) => s.system)).toEqual(['umami'])
    const firstSteps = await steps(requestId)
    expect(firstSteps.map((s) => s.system)).toEqual(systems)
    const failed = firstSteps.find((s) => s.system === 'umami')
    expect(failed).toMatchObject({ action: 'PROVISION', status: 'FAILED', attempts: 1, external_ref: null })
    const eight = await mappings()
    expect(eight.map((m) => m.system)).toEqual(systems.filter((s) => s !== 'umami'))
    expect(await journal()).toEqual([])

    async function reconcile(id: string, before: readonly TenantMappingRecord[]) {
      const receipts = await service('worker').reconcileTenantSystems(ctx('j5.reconcile'), { tenantId, requestId: id })
      const runs = await steps(id)
      const current = await mappings()
      expect(receipts).toStrictEqual(before.map(({ system, externalId }) => ({ system, externalId, runId: expect.any(String), reconcileResult: 'MATCH' })))
      expect(runs).toStrictEqual(
        receipts.map(({ system, externalId, runId }) => ({
          id: runId,
          system,
          action: 'RECONCILE',
          status: 'SUCCEEDED',
          attempts: 1,
          external_ref: externalId,
          result: { reconcileResult: 'MATCH' },
        })),
      )
      expect(current).toStrictEqual(before.map((m, i) => ({ ...m, lastRunId: receipts[i]?.runId, reconcileResult: 'MATCH' })))
      expect(await journal()).toContainEqual({
        id: expect.any(String),
        action: 'j5.tenant.reconciled',
        metadata: { requestId: id, checkedCount: before.length, missingCount: 0 },
      })
      return { current, runs }
    }

    const firstCheck = randomUUID()
    const first = await reconcile(firstCheck, eight)
    const initialAudit = await journal()
    expect(initialAudit).toHaveLength(1)
    expect(await steps(requestId)).toStrictEqual(firstSteps)
    expect(umami).toHaveBeenCalledTimes(1)

    const repaired = await provision()
    expect(repaired.completed).toBe(true)
    expect(umami).toHaveBeenCalledTimes(2)
    expect(umami.mock.calls[1]).toEqual(umami.mock.calls[0])
    const repairedSteps = await steps(requestId)
    expect(repairedSteps).toStrictEqual(
      firstSteps.map((s) => (s.system === 'umami' ? { ...s, status: 'SUCCEEDED', attempts: 2, external_ref: originalId } : s)),
    )
    const nine = await mappings()
    expect(nine.map((m) => m.system)).toEqual(systems)
    expect(nine.filter((m) => m.system !== 'umami')).toStrictEqual(first.current)
    expect(nine.find((m) => m.system === 'umami')).toMatchObject({
      externalId: originalId,
      status: 'ACTIVE',
      objectKind: 'WEBSITE',
      lastRunId: failed?.id,
      reconcileResult: null,
    })
    const completedAudit = await journal()
    expect(completedAudit).toHaveLength(2)
    expect(completedAudit).toEqual(expect.arrayContaining(initialAudit))
    expect(completedAudit).toContainEqual({ id: expect.any(String), action: 'j5.tenant.provisioned', metadata: { requestId, systemCount: 9 } })

    // A new reconciliation checks all nine. Redelivering the provisioning receipt must not reset those results.
    const second = await reconcile(randomUUID(), nine)
    const finalAudit = await journal()
    expect(finalAudit).toHaveLength(3)
    expect(finalAudit).toEqual(expect.arrayContaining(completedAudit))
    expect((await provision()).completed).toBe(true)
    expect(umami).toHaveBeenCalledTimes(2)
    expect(await mappings()).toStrictEqual(second.current)
    expect(await steps(firstCheck)).toStrictEqual(first.runs)
    expect(await steps(requestId)).toStrictEqual(repairedSteps)
    expect(await journal()).toStrictEqual(finalAudit)
    expect(network).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
