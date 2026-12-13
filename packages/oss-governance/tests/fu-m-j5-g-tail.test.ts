// FU-M-J5-G-TAIL 独立验收；合成租户、PGlite 与本地适配器，未在真实 PostgreSQL 验证。
import { randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const staffId = randomUUID()
const staff = { staffId, reason: '合成编排验收' }
const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(32).toString('hex') })
const ctx = (action: string, tenantId: string) => ({ workflowKey: 'j5.tenant.' + action, runId: randomUUID(), tenantId })
let db: TestDb
let gov: ReturnType<typeof createPgOssGovernanceService>
type Row = { id: string; action: string; status: string; last_error: string | null }
async function history(tenantId: string) {
  return (await db.db.asPlatform(staff, (tx) => tx.query<Row>(
    "SELECT id::text,action,status,last_error FROM provision_run WHERE tenant_id=$1 AND system='umami'", [tenantId],
  ))).rows
}
async function newTenant() {
  const tenantId = randomUUID()
  await db.db.asPlatform(staff, (tx) => tx.query(
    "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Synthetic Inc.','合成商户','MY','lighting','1.0')",
    [tenantId, 'tail-' + tenantId.slice(0, 12)],
  ))
  expect((await gov.provisionTenantSystems(ctx('provision', tenantId), { tenantId, requestId: randomUUID() })).completed).toBe(true)
  return tenantId
}
async function deletedFixture() {
  const tenantId = await newTenant()
  const requestId = randomUUID()
  const replay = () => gov.deleteTenantSystems(ctx('delete', tenantId), { tenantId, requestId, reason: '仅清理模拟测试对象' })
  expect((await replay()).completed).toBe(true)
  const deletionRows = async () => (await history(tenantId)).filter((row) => row.action === 'DELETE')
  const original = await deletionRows()
  expect(original).toHaveLength(1)
  const prior = new Set(original.map((row) => row.id))
  const later = async () => (await deletionRows()).filter((row) => !prior.has(row.id))
  const addResidue = () => suite.analytics.provisionTenant(tenantId, randomUUID())
  return { tenantId, replay, later, addResidue }
}
async function afterOneSuccessfulRecheck() {
  const f = await deletedFixture()
  await f.addResidue()
  expect((await f.replay()).completed).toBe(true)
  const prior = await f.later()
  expect(prior).toHaveLength(1)
  expect(prior[0]?.status).toBe('SUCCEEDED')
  const previous = prior[0]?.id
  return { ...f, previous, fresh: async () => (await f.later()).filter((row) => row.id !== previous) }
}
beforeAll(async () => {
  db = await createTestDb({ engine: 'pglite' })
  await db.admin.exec("SET ROLE app_platform; INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES('" + staffId +
    "','tail-fixture@example.test','测试员',now()); INSERT INTO staff_account(user_id,role) VALUES('" + staffId + "','OPERATIONS'); RESET ROLE;")
  gov = createPgOssGovernanceService({ db: db.db, suite })
  await gov.seedComponentRegistry(staff)
}, 120_000)
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await db?.close() })

describe('FU-M-J5-G-TAIL：编排结果与持久记录一致', () => {
  it('A 停用回执晚于已确认的恢复：恢复适配器状态，或者留下可重试的恢复工作', async () => {
    const tenantId = await newTenant()
    let active = true
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementation(async () => {
      active = true
      return { externalOrgId: 'synthetic-analytics-org' }
    })
    vi.spyOn(suite.analytics, 'suspendTenant').mockImplementationOnce(async () => {
      // 只构造已确认的恢复事实，不制造锁竞争、不改租约；保留状态触发器。
      await db.db.asSystem(ctx('resume', tenantId), async (tx) => {
        const id = randomUUID()
        await tx.query("INSERT INTO provision_run(id,tenant_id,request_id,action,system,idempotency_key) VALUES($1,$2,$3,'RESUME','umami',$4)",
          [id, tenantId, randomUUID(), 'fixture-resume:' + id])
        await tx.query("UPDATE provision_run SET status='RUNNING' WHERE id=$1", [id])
        await tx.query("UPDATE provision_run SET status='SUCCEEDED' WHERE id=$1", [id])
      })
      active = false
    })
    const result = await gov.transitionTenantSystems(ctx('suspend', tenantId), {
      tenantId, requestId: randomUUID(), action: 'SUSPEND', reason: '合成暂停请求',
    })
    expect(result.completed).toBe(false)
    expect((await gov.listTenantMappings(staff, tenantId)).find((m) => m.system === 'umami')?.status).toBe('ACTIVE')
    const retryable = (await history(tenantId)).some((r) => ['RESUME', 'RECONCILE'].includes(r.action) && ['PENDING', 'FAILED'].includes(r.status))
    expect(active || retryable).toBe(true)
  })
  it('B started_at 是实际转为 RUNNING 的时间，不是事务开始时间', async () => {
    const tenantId = await newTenant()
    await db.db.asSystem(ctx('reconcile', tenantId), async (tx) => {
      const id = randomUUID()
      await tx.query("INSERT INTO provision_run(id,tenant_id,request_id,action,system,idempotency_key) VALUES($1,$2,$3,'RECONCILE','umami',$4)",
        [id, tenantId, randomUUID(), 'fixture-clock:' + id])
      await new Promise((resolve) => setTimeout(resolve, 30))
      // 在数据库内比较，避免 JS 日期截断；不需要并发事务。
      const mark = (await tx.query<{ ts: string }>('SELECT clock_timestamp()::text AS ts')).rows[0]?.ts
      expect(mark).toBeTruthy()
      await tx.query("UPDATE provision_run SET status='RUNNING' WHERE id=$1", [id])
      const row = (await tx.query<{ valid: boolean }>(
        'SELECT started_at >= $2::timestamptz AND started_at <= clock_timestamp() AS valid FROM provision_run WHERE id=$1', [id, mark],
      )).rows[0]
      expect(row?.valid).toBe(true)
    })
  })
  it('F1 重放首次状态检查失败：本轮有失败步骤和非空错误', async () => {
    const f = await deletedFixture()
    vi.spyOn(suite.analytics, 'hasAnyTenantData').mockRejectedValueOnce(new Error('合成状态读取暂不可用'))
    const result = await f.replay()
    expect(result.completed).toBe(false)
    expect(result.failedSystems).toContain('umami')
    expect((await f.later()).filter((row) => row.status === 'FAILED' && row.last_error?.trim())).toHaveLength(1)
  })
  it('F2 前次补清成功后又有合成残留：本轮成功独立留痕，干净重放不追加', async () => {
    const f = await afterOneSuccessfulRecheck()
    await f.addResidue()
    expect((await f.replay()).completed).toBe(true)
    expect(await suite.analytics.hasAnyTenantData(f.tenantId)).toBe(false)
    const fresh = await f.fresh()
    expect(fresh).toHaveLength(1)
    expect(fresh[0]).toMatchObject({ status: 'SUCCEEDED', last_error: null })
    expect((await f.later()).find((row) => row.id === f.previous)?.status).toBe('SUCCEEDED')
    expect((await f.replay()).completed).toBe(true)
    expect(await f.fresh()).toEqual(fresh)
  })
  it('F3 前次补清成功后本次清理失败：旧成功记录不变，本轮独立记错', async () => {
    const f = await afterOneSuccessfulRecheck()
    await f.addResidue()
    vi.spyOn(suite.analytics, 'purgeTenantData').mockRejectedValueOnce(new Error('合成清理服务暂不可用'))
    const result = await f.replay()
    expect(result.completed).toBe(false)
    expect(result.failedSystems).toContain('umami')
    expect((await f.later()).find((row) => row.id === f.previous)?.status).toBe('SUCCEEDED')
    expect((await f.fresh()).filter((row) => row.status === 'FAILED' && row.last_error?.trim())).toHaveLength(1)
  })
  it('F0 正向对照：无残留的重复确认不调用模拟清理，也不新增步骤', async () => {
    const f = await deletedFixture()
    const purge = vi.spyOn(suite.analytics, 'purgeTenantData')
    expect((await f.replay()).completed).toBe(true)
    expect((await f.replay()).completed).toBe(true)
    expect(purge).not.toHaveBeenCalled()
    expect(await f.later()).toEqual([])
  })
})
