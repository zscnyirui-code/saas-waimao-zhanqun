// FIX-M-J5 第四轮独立验收测试（非实现方编写，J2-03）：对应第三轮修复后安全复核的 M1、M2（中）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变）：
// - M1：停用（SUSPEND）遇到已退出（RETIRED）的系统，按 0145 触发器允许照常编排：调用该系统的 suspendTenant 一次，映射置 SUSPENDED，
//   不进 failedSystems；全部成功则 completed:true，j5.tenant.suspended 审计只写一次；同一 requestId 重放不再调用外部。
//   CANDIDATE / REJECTED 仍按失败处理（第三轮 R2 已锁定）。只作用于本租户：别的租户的映射与外部调用不受影响。
// - M2：PROVISION / RESUME 的 RUNNING 步骤只在租约期内（started_at 距数据库 now() 不超过 15 分钟）算“进行中”并挡住删除；
//   超过租约的崩溃残留不挡删除（起步与收尾两处判断都按租约）。
//   a) 残留超租约：删除 completed:true，9 个系统 hasAnyTenantData 全 false，无非 DELETED 映射，删除审计一次；
//      之后原开户 requestId 重跑抛 'invalid_state'（墓碑），不调外部 provisionTenant。
//   b) 残留在租约内（刚开始、或 14 分钟前）：删除抛 'invalid_state'，不调 purge，不留 DELETE 步骤；租约内换 runId 同号重跑开户
//      completed:false、该系统 RUNNING、不调外部；残留超租约后换 runId 重跑才完成（FIX-M-J5-C 第 1 项租约裁定，claude-0zpn2c，2026-12-03）。
//   c) 残留 RUNNING 的系统被改为 RETIRED 后同号重跑开户：不得报告 completed:true（仍有未到终态的步骤），不写开户审计。
// 测试里模拟“崩溃残留”的方式：开户在 umami 外部调用成功后、记结果的事务前抛出；超租约用表属主临时关触发器，
//   把该步骤的 started_at（及 updated_at）改到 16 分钟前（0145 触发器不允许应用改 started_at）。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c9${String(n).padStart(6, '0')}-0000-4000-8000-0000000000cf`
const STAFF = 'e8900000-2222-4000-8000-000000000009'
const req = (n: number) => `a8900000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5 第四轮独立验收核验' }

const SYSTEM_ADAPTERS: readonly (readonly [string, (s: PlatformAdapterSuite) => TenantSystemLifecycle])[] = [
  ['chatwoot', (s) => s.inbox],
  ['hyperswitch', (s) => s.payment],
  ['lago', (s) => s.billing],
  ['langfuse', (s) => s.observability],
  ['litellm', (s) => s.modelGateway],
  ['logto', (s) => s.auth],
  ['novu', (s) => s.notification],
  ['trigger-dev', (s) => s.workflow],
  ['umami', (s) => s.analytics],
]
const ALL_SYSTEMS = SYSTEM_ADAPTERS.map(([k]) => k)

describe('FIX-M-J5 第四轮：停用照常处理已退出系统、崩溃残留的开户步骤按租约不再永久挡删除（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const allData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, true]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const stepRows = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ system: string; status: string }>(`SELECT system, status FROM provision_run WHERE tenant_id = $1 AND action = $2 ORDER BY system`, [
          tenantId,
          action,
        ]),
      )
    ).rows
  const setComp = (key: string, status: string) => t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = $2 WHERE key = $1`, [key, status]))
  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const suspend = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '欠费冻结' })
  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)
  const expectDeleteInvariant = async (tenantId: string) => {
    expect(await presence(tenantId)).toEqual(noData())
    expect((await liveMappings(tenantId)).map((m) => `${m.system}:${m.status}`)).toEqual([])
  }

  // 模拟开户进程崩溃：umami（字母序最后）的外部 provisionTenant 已成功建出对象，记结果的事务开始前进程“死掉”，
  // 于是 umami 的 PROVISION 步骤永久停在 RUNNING，外部有数据却没有映射；其余 8 个系统已完成。
  const crashProvisionAtUmami = async (tenantId: string, requestId: string, runId: string) => {
    let killNext = false
    const crashingDb = Object.create(t.db) as typeof t.db
    crashingDb.asSystem = (async (ctx: unknown, fn: unknown) => {
      if (killNext) {
        killNext = false
        throw new Error('模拟开户进程崩溃')
      }
      return (t.db.asSystem as (c: unknown, f: unknown) => Promise<unknown>)(ctx, fn)
    }) as typeof t.db.asSystem
    const crashingGov = createPgOssGovernanceService({ db: crashingDb, suite })
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      const r = await orig(a, k)
      killNext = true
      return r
    })
    await expect(crashingGov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })).rejects.toThrow('模拟开户进程崩溃')
    vi.restoreAllMocks()
    const notDone = (await stepRows(tenantId, 'PROVISION')).filter((r) => r.status !== 'SUCCEEDED')
    expect(notDone).toEqual([{ system: 'umami', status: 'RUNNING' }])
    expect((await suite.analytics.hasAnyTenantData(tenantId)) as boolean).toBe(true)
  }

  // 把本租户 RUNNING 的 PROVISION 步骤的开始时间改到 minutesAgo 分钟前（表属主临时关闭触发器，只为构造历史残留）
  const ageRunningProvision = async (tenantId: string, minutesAgo: number, mustExist = true) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes', updated_at = now() - interval '${minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = 'PROVISION' AND status = 'RUNNING';
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ age_ok: boolean }>(
        `SELECT (now() - started_at) BETWEEN interval '${minutesAgo} minutes' - interval '1 minute' AND interval '${minutesAgo} minutes' + interval '1 minute' AS age_ok
           FROM provision_run WHERE tenant_id = $1 AND action = 'PROVISION' AND status = 'RUNNING'`,
        [tenantId],
      ),
    )
    if (mustExist || r.rows.length > 0) expect(r.rows).toEqual([{ age_ok: true }])
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 20 }, (_, i) => `('${TEN(i + 1)}','fixj5r4-${i + 1}','FixJ5 R4 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5r4-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => {
    await t.close()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await setComp('umami', 'ADOPTED')
  })

  // ---------------------------------------------------------------- M1 停用遇已退出（RETIRED）系统

  it('M1 umami 设为 RETIRED 后停用：completed:true、failedSystems 为空，umami suspendTenant 调 1 次且映射 SUSPENDED；同号重放不再调外部，审计只写一次；别的租户不受影响', async () => {
    const tid = TEN(1)
    const other = TEN(2)
    expect((await provision(tid, req(1), 'm1-p')).completed).toBe(true)
    expect((await provision(other, req(2), 'm1-po')).completed).toBe(true)
    await setComp('umami', 'RETIRED')

    const suspendSpies = spyAll('suspendTenant')
    const s = await suspend(tid, req(3), 'm1-s')
    expect(s.failedSystems).toEqual([])
    expect(s.completed).toBe(true)
    expect([...s.updatedSystems].sort()).toEqual(ALL_SYSTEMS)
    for (const [key, spy] of suspendSpies) {
      expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: [tid] })
    }
    expect(await mappingStatuses(tid)).toEqual(allStatus('SUSPENDED'))
    expect((await stepRows(tid, 'SUSPEND')).find((r) => r.system === 'umami')).toEqual({ system: 'umami', status: 'SUCCEEDED' })
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)

    // 重放（回调或工作流重试）多次只生效一次
    for (let i = 0; i < 2; i++) {
      const again = await suspend(tid, req(3), `m1-s-replay-${i}`)
      expect(again.completed).toBe(true)
      expect(again.failedSystems).toEqual([])
    }
    for (const [key, spy] of suspendSpies) expect({ key, calls: spy.mock.calls.length }).toEqual({ key, calls: 1 })
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)

    // 跨租户：乙的映射仍全 ACTIVE、外部数据仍在、没有停用步骤与审计
    expect(await mappingStatuses(other)).toEqual(allStatus('ACTIVE'))
    expect(await presence(other)).toEqual(allData())
    expect(await stepRows(other, 'SUSPEND')).toEqual([])
    expect(await auditCount(other, 'j5.tenant.suspended')).toBe(0)
  })

  // ---------------------------------------------------------------- M2a 残留超租约不挡删除

  it('M2a 开户崩溃残留 RUNNING 步骤且已超 15 分钟租约：删除 completed:true 并清空 9 个系统（含只有外部数据没映射的 umami）；同号删除重放只审计一次；原开户 requestId 重跑抛 invalid_state 且不调外部', async () => {
    const tid = TEN(3)
    await crashProvisionAtUmami(tid, req(10), 'm2a-crash')
    await ageRunningProvision(tid, 16)

    const purgeSpies = spyAll('purgeTenantData')
    const d = await del(tid, req(11), 'm2a-del')
    expect(d.failedSystems).toEqual([])
    expect(d.completed).toBe(true)
    expect([...d.deletedSystems.map((x) => x.system)].sort()).toEqual(ALL_SYSTEMS)
    for (const [key, spy] of purgeSpies) expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: [tid] })
    await expectDeleteInvariant(tid)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

    for (let i = 0; i < 2; i++) expect((await del(tid, req(11), `m2a-del-replay-${i}`)).completed).toBe(true)
    expect(totalCalls(purgeSpies)).toBe(ALL_SYSTEMS.length)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

    // 墓碑：原开户 requestId 重跑（含重放多次）一律被拒，不调外部、不复活映射
    const provSpies = spyAll('provisionTenant')
    for (let i = 0; i < 2; i++) {
      await expect(provision(tid, req(10), `m2a-reprov-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })
    }
    await expect(provision(tid, req(12), 'm2a-reprov-new')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(totalCalls(provSpies)).toBe(0)
    await expectDeleteInvariant(tid)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(0)
  })

  it('M2a 跨租户：甲的残留已超租约可删除，乙的同类残留仍在租约内则乙的删除照样被拒', async () => {
    const tA = TEN(4)
    const tB = TEN(5)
    await crashProvisionAtUmami(tA, req(20), 'm2ax-crash-a')
    await crashProvisionAtUmami(tB, req(21), 'm2ax-crash-b')
    await ageRunningProvision(tA, 16)

    const dA = await del(tA, req(22), 'm2ax-del-a')
    expect(dA.completed).toBe(true)
    await expectDeleteInvariant(tA)

    const purgeSpies = spyAll('purgeTenantData')
    await expect(del(tB, req(23), 'm2ax-del-b')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(totalCalls(purgeSpies)).toBe(0)
    expect(await stepRows(tB, 'DELETE')).toEqual([])
    expect(await presence(tB)).toEqual(allData())
  })

  // ---------------------------------------------------------------- M2b 残留在租约内仍挡删除

  for (const minutesAgo of [0, 14]) {
    it(`M2b 开户 RUNNING 步骤开始于 ${minutesAgo} 分钟前（租约内）：删除抛 invalid_state、不调 purge、不留 DELETE 步骤、不写删除审计；租约内换 runId 同号重跑不调外部、completed:false，超租约后换 runId 重跑可完成`, async () => {
      const tid = TEN(minutesAgo === 0 ? 6 : 7)
      const reqBase = minutesAgo === 0 ? 30 : 40
      await crashProvisionAtUmami(tid, req(reqBase), `m2b-crash-${minutesAgo}`)
      if (minutesAgo > 0) await ageRunningProvision(tid, minutesAgo)

      const purgeSpies = spyAll('purgeTenantData')
      for (let i = 0; i < 2; i++) {
        await expect(del(tid, req(reqBase + 1), `m2b-del-${minutesAgo}-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })
      }
      expect(totalCalls(purgeSpies)).toBe(0)
      expect(await stepRows(tid, 'DELETE')).toEqual([])
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
      vi.restoreAllMocks()

      // 改动原因：FIX-M-J5-C 第 1 项租约裁定（claude-0zpn2c，2026-12-03）。租约内换 runId 同号重跑属于并发重复，
      // 不得再调外部：completed:false、umami 报 RUNNING、不调任何 provisionTenant；须先把残留推过 15 分钟租约，换 runId 重跑才可完成。
      const provSpies = spyAll('provisionTenant')
      const inLease = await provision(tid, req(reqBase), `m2b-inlease-${minutesAgo}`)
      expect(inLease.completed).toBe(false)
      expect(inLease.steps.find((s) => s.system === 'umami')?.status).toBe('RUNNING')
      expect(totalCalls(provSpies)).toBe(0)
      expect((await stepRows(tid, 'PROVISION')).find((r) => r.system === 'umami')?.status).toBe('RUNNING')
      vi.restoreAllMocks()

      // 被拒的删除没有留下墓碑：残留超租约后换 runId 同号重跑开户，把残留步骤推到终态并完成
      await ageRunningProvision(tid, 16)
      const p = await provision(tid, req(reqBase), `m2b-rerun-${minutesAgo}`)
      expect(p.completed).toBe(true)
      expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
      expect((await stepRows(tid, 'PROVISION')).every((r) => r.status === 'SUCCEEDED')).toBe(true)
    })
  }

  // ---------------------------------------------------------------- M2c 残留系统被退出后同号重跑开户

  it('M2c 残留 RUNNING 的 umami 被改为 RETIRED 后同号重跑开户：不得报告 completed:true、不写开户审计；残留超租约后删除可完成并清掉 umami 外部数据', async () => {
    const tid = TEN(8)
    await crashProvisionAtUmami(tid, req(50), 'm2c-crash')
    await setComp('umami', 'RETIRED')

    for (let i = 0; i < 2; i++) {
      const r = await provision(tid, req(50), `m2c-rerun-${i}`).catch((err: unknown) => err)
      expect((r as { completed?: unknown } | undefined)?.completed).not.toBe(true)
    }
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(0)

    // 重跑后 umami 步骤可能被实现推到 FAILED（终态），也可能仍是 RUNNING：仍是 RUNNING 才需要让它超租约
    await ageRunningProvision(tid, 16, false)
    const d = await del(tid, req(51), 'm2c-del')
    expect(d.completed).toBe(true)
    await expectDeleteInvariant(tid)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })
})
