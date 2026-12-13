// J5-08: exercise one already registered repair through the public service, not a live recovery.
import { randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite, type TenantDataLifecycle } from '@platform/adapters'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

it('persists only the winning single-system attempt and does not repeat work or audit on replay', async () => {
  const fixture = await createTestDb({ engine: 'pglite' })
  const { db } = fixture
  const staff = { staffId: randomUUID(), reason: '合成补偿验收' }
  const ctx = (tenantId: string, action: string) => ({ tenantId, workflowKey: 'j5.tenant.' + action, runId: randomUUID() })
  const tenantId = randomUUID()
  const peer = randomUUID()
  const requestId = randomUUID()
  const stepId = randomUUID()
  const idem = 'resume-backfill:' + randomUUID()
  const network = vi.fn(() => {
    throw new Error('No network in this fixture')
  })

  try {
    vi.stubGlobal('fetch', network)
    const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(32).toString('hex') })
    const systems: TenantDataLifecycle[] = [
      suite.auth,
      suite.modelGateway,
      suite.billing,
      suite.notification,
      suite.inbox,
      suite.workflow,
      suite.analytics,
      suite.observability,
      suite.payment,
    ]
    const calls = systems.map((adapter, index) =>
      vi.spyOn(adapter, 'provisionTenant').mockImplementation(async (id) => ({ externalOrgId: 'fixture-' + index + '-' + id })),
    )
    const gov = createPgOssGovernanceService({ db, suite })
    await fixture.admin.exec(`SET ROLE app_platform;
      INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES('${staff.staffId}','operator@example.test','Fixture',now());
      INSERT INTO staff_account(user_id,role) VALUES('${staff.staffId}','OPERATIONS'); RESET ROLE;`)
    await gov.seedComponentRegistry(staff)
    for (const id of [tenantId, peer]) {
      await db.asPlatform(staff, (tx) =>
        tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Fixture','样例','MY','lighting','1.0')",
          [id, 'qa-' + id.slice(0, 12)],
        ),
      )
      const created = await gov.provisionTenantSystems(ctx(id, 'provision'), { tenantId: id, requestId: randomUUID() })
      expect(created.completed).toBe(true)
    }
    const mappings = () => Promise.all([gov.listTenantMappings(staff, tenantId), gov.listTenantMappings(staff, peer)])
    const before = await mappings()
    for (const rows of before) expect(rows).toHaveLength(9)
    const account = before[0].find((m) => m.system === 'umami')
    if (!account) throw new Error('Missing fixture account')
    for (const call of calls) call.mockClear()

    // Only seed the pending step. Database triggers assign attempts; the service writes every outcome.
    await db.asSystem(ctx(tenantId, 'resume'), (tx) =>
      tx.query("INSERT INTO provision_run(id,tenant_id,request_id,action,system,idempotency_key) VALUES($1,$2,$3,'RESUME','umami',$4)", [
        stepId,
        tenantId,
        requestId,
        idem,
      ]),
    )
    const resume = () => gov.transitionTenantSystems(ctx(tenantId, 'resume'), { tenantId, requestId, action: 'RESUME' })
    const readSteps = async () =>
      (
        await db.asPlatform(staff, (tx) =>
          tx.query("SELECT id,tenant_id,request_id,system,status,attempts,idempotency_key,external_ref,last_error FROM provision_run WHERE action='RESUME'"),
        )
      ).rows
    const readAudit = async () =>
      (
        await db.asPlatform(staff, (tx) =>
          tx.query("SELECT id,tenant_id,actor_type,target_id,target_type,metadata FROM audit_log WHERE action='j5.tenant.resumed'"),
        )
      ).rows
    const step = { id: stepId, tenant_id: tenantId, request_id: requestId, system: 'umami', idempotency_key: idem }

    vi.mocked(suite.analytics.provisionTenant).mockRejectedValueOnce(new Error('Fixture unavailable'))
    expect(await resume()).toMatchObject({ completed: false, failedSystems: ['umami'], updatedSystems: [] })
    expect(await readSteps()).toEqual([{ ...step, status: 'FAILED', attempts: 1, external_ref: null, last_error: expect.any(String) }])
    expect(await readAudit()).toEqual([])

    // Replay inside the inert adapter to observe a committed RUNNING step without timers or lease manipulation.
    let during: Awaited<ReturnType<typeof resume>> | undefined
    vi.mocked(suite.analytics.provisionTenant).mockImplementationOnce(async () => {
      during = await resume()
      return { externalOrgId: account.externalId }
    })
    const done = { completed: true, updatedSystems: ['umami'], failedSystems: [] }
    expect(await resume()).toMatchObject(done)
    expect(during).toMatchObject({ completed: false, updatedSystems: [], unconfirmedSystems: ['umami'] })
    const success = [{ ...step, status: 'SUCCEEDED', attempts: 2, external_ref: account.externalId, last_error: null }]
    expect(await readSteps()).toEqual(success)
    const audit = await readAudit()
    expect(audit).toMatchObject([
      {
        tenant_id: tenantId,
        actor_type: 'SYSTEM',
        target_type: 'tenant',
        target_id: tenantId,
        metadata: { requestId, system: 'umami', systemCount: 1, repairAttempt: 2 },
      },
    ])

    expect(await resume()).toMatchObject(done)
    expect(await readSteps()).toEqual(success)
    expect(await readAudit()).toEqual(audit)
    expect(await mappings()).toEqual(before)
    expect(calls.flatMap((call) => call.mock.calls)).toHaveLength(2)
    expect(vi.mocked(suite.analytics.provisionTenant).mock.calls).toEqual([
      [tenantId, idem],
      [tenantId, idem],
    ])
    expect(network).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
