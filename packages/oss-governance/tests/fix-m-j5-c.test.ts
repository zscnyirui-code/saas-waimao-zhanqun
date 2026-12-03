// FIX-M-J5-C 独立验收测试（非实现方编写，J2-03）第一部分：步骤租约防并发重复调外部、删除遇非 ADOPTED 组件、
// 重复开户外部返回新对象（孤儿）、同号重跑收敛（R3）。第二部分（R5 错误映射、R6 恢复覆盖、审计去重防伪造、放弃卡住步骤）
// 在 fix-m-j5-c-ops.test.ts。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
// 不覆盖 assertRequestScope 与插入之间的并发窗口（只能在真库验证）。
//
// 对实现者的接口约定（PgOssGovernanceService 已有方法签名不变）：
//
// 1. 步骤租约（全部动作共用 beginStep 的地方：PROVISION / SUSPEND / RESUME / DELETE / EXPORT / PURGE）
//    - 步骤的“持有者”是发起它的 SystemCtx：workflowKey + runId（asSystem 已把它写进 app.access_reason = 'system:<workflowKey>:<runId>'；
//      实现可加列如 provision_run.lease_owner，需迁移）。
//    - 同一（租户、动作、requestId、系统）的步骤处于 RUNNING 且租约未过期（started_at 距数据库 now() 不超过 15 分钟）时，
//      另一个持有者（不同 runId，哪怕是另一个服务实例）重跑同一请求：不得再调该系统的外部适配器，不改该步骤（attempts 不变），
//      本次结果里该系统 status 'RUNNING'，completed:false。
//    - 同一持有者（同 workflowKey + runId，如工作流在崩溃后按原 runId 重试）可原样再进：照常调外部，完成后 completed:true。
//    - 租约过期后任何持有者可接手重试（续租，第五轮已锁定）。
//    注意：这与第四轮 M2b（locks-fix-m-j5-round4-tests.json，租约内以不同 runId 同号重跑开户要求 completed:true）冲突，
//    需由所有者 / 主会话裁定 M2b 的处理，本文件不改它。
//
// 2. deleteTenantSystems 遇到组件状态为 CANDIDATE / REJECTED（触发器不允许为它建编排步骤）的受管系统：
//    不得中途抛错（不论原始错误还是 AppError）；该系统进 failedSystems，不调它的 purgeTenantData，其映射与外部数据不变；
//    其余系统照常 purge 并置 DELETED；completed:false，不写 j5.tenant.deleted。组件恢复 ADOPTED 后同号重跑只补做该系统，completed:true，审计只一次。
//
// 3. 重复开户外部返回了新对象编号（与该租户该系统已有的 ACTIVE 映射不同）：
//    - 映射保持原来的编号（唯一权威），不覆盖、不另建；新编号不得写进 ext_tenant_map 的任何一行。
//    - 本次 PROVISION 步骤 SUCCEEDED，external_ref 记权威编号（返回的 steps[].externalId 也是权威编号，重放同样）；
//      多出来的对象记为孤儿：该步骤 result.orphanExternalIds 是包含新编号的数组；
//      并写审计 action 'j5.tenant.orphan_detected'（actor_type SYSTEM，tenant_id 为本租户），
//      metadata 含 { requestId, system, externalId: 权威编号, orphanExternalId: 新编号 }；同号重放不重复写、不再调外部。
//    - 外部返回的编号与映射一致（正常幂等）时不记孤儿、不写该审计。
//
// 4. R3 收敛：deleteTenantSystems 的结果满足 completed === (failedSystems.length === 0)；
//    本次结束后仍有非 DELETED 映射的系统（含不在受管清单里的已采用系统）必须逐个列进 failedSystems，不允许 completed:false 而 failedSystems 为空；
//    部分失败后同号重跑，全部系统成功时 completed:true、failedSystems 为空。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c5${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c5`
const STAFF = 'e8c00000-2222-4000-8000-000000000009'
const req = (n: number) => `a8c00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 独立验收核验' }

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

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown; code: unknown; name: unknown; message: string }
const settle = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({
      ok: false as const,
      error,
      code: (error as { code?: unknown })?.code,
      name: (error as { name?: unknown })?.name,
      message: String((error as Error)?.message ?? error),
    }),
  )

describe('FIX-M-J5-C 第一部分：步骤租约、删除遇非 ADOPTED 组件、重复开户孤儿、同号重跑收敛（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  // 模拟另一个工作进程：同一个库、同一套外部系统、另一个服务实例
  let gov2: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const stepRow = async (tenantId: string, action: string, system: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; status: string; attempts: number; external_ref: string | null; result: unknown }>(
          `SELECT id, status, attempts, external_ref, result FROM provision_run WHERE tenant_id = $1 AND action = $2 AND system = $3 ORDER BY created_at`,
          [tenantId, action, system],
        ),
      )
    ).rows
  const setComp = (key: string, status: string) => t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = $2 WHERE key = $1`, [key, status]))
  const provision = (g: typeof gov, tenantId: string, requestId: string, runId: string) =>
    g.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (g: typeof gov, tenantId: string, requestId: string, runId: string) =>
    g.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const spyAll = (method: 'provisionTenant' | 'purgeTenantData') => SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const callsBy = (spies: readonly (readonly [string, { mock: { calls: unknown[][] } }])[]) =>
    Object.fromEntries(spies.map(([k, s]) => [k, s.mock.calls.length]))
  const allCount = (n: number) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, n]))

  // 模拟崩溃：umami 外部开户已成功（外部有对象），记结果的事务前进程死掉 → umami 的 PROVISION 步骤停在 RUNNING（租约内），由 runId 持有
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
    await expect(provision(crashingGov, tenantId, requestId, runId)).rejects.toThrow('模拟开户进程崩溃')
    vi.restoreAllMocks()
    const rows = await stepRow(tenantId, 'PROVISION', 'umami')
    expect(rows.map((r) => r.status)).toEqual(['RUNNING'])
  }

  const ageRunning = async (tenantId: string, action: string, minutesAgo: number) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes', updated_at = now() - interval '${minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = '${action}' AND status = 'RUNNING';
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 30 }, (_, i) => `('${TEN(i + 1)}','fixj5c-${i + 1}','FixJ5C ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5c-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    gov2 = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => {
    await t.close()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const k of ALL_SYSTEMS) await setComp(k, 'ADOPTED')
  })

  // ================================================================ 1. 步骤租约防并发重复调外部

  it('1a 开户：lago 外部调用进行中，另一个工作进程（不同 runId）同号重跑开户：不再调 lago，lago 报 RUNNING、completed:false；全程每个系统 provisionTenant 只调 1 次；原进程完成 completed:true', async () => {
    const tid = TEN(1)
    const lagoOrig = suite.billing.provisionTenant.bind(suite.billing)
    const spies = spyAll('provisionTenant')
    const lagoSpy = spies.find(([k]) => k === 'lago')?.[1]
    expect(lagoSpy).toBeDefined()
    let run2: Outcome<Awaited<ReturnType<typeof gov.provisionTenantSystems>>> | undefined
    let lagoAttemptsDuring = -1
    lagoSpy?.mockImplementationOnce(async (a: string, k: string) => {
      run2 = await settle(provision(gov2, tid, req(1), 'dup-run-2'))
      lagoAttemptsDuring = (await stepRow(tid, 'PROVISION', 'lago'))[0]?.attempts ?? -1
      return lagoOrig(a, k)
    })
    const run1 = await settle(provision(gov, tid, req(1), 'dup-run-1'))

    // 每个系统的外部开户全程只调一次（lago 的那一次是原进程的）
    expect(callsBy(spies)).toEqual(allCount(1))
    expect(run2?.ok ? 'resolved' : `rejected:${String(run2?.ok === false ? run2.code : '')}`).toBe('resolved')
    if (run2?.ok) {
      expect(run2.value.completed).toBe(false)
      expect(run2.value.steps.find((s) => s.system === 'lago')?.status).toBe('RUNNING')
    }
    // 第二个进程没有动 lago 步骤（attempts 仍为 1）
    expect(lagoAttemptsDuring).toBe(1)
    expect(run1).toMatchObject({ ok: true, value: { completed: true } })
    expect(await mappingStatuses(tid)).toEqual(Object.fromEntries(ALL_SYSTEMS.map((k) => [k, 'ACTIVE'])))
    expect((await stepRow(tid, 'PROVISION', 'lago'))[0]).toMatchObject({ status: 'SUCCEEDED', attempts: 1 })
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })

  it('1c 删除：lago purge 进行中，另一进程同号重跑删除：第二个进程不调任何 purge；全程每个系统 purgeTenantData 只调 1 次；原进程 completed:true，删除审计 1 条', async () => {
    const tid = TEN(3)
    expect((await provision(gov, tid, req(10), 'p-1c')).completed).toBe(true)
    const lagoOrig = suite.billing.purgeTenantData.bind(suite.billing)
    const spies = spyAll('purgeTenantData')
    const lagoSpy = spies.find(([k]) => k === 'lago')?.[1]
    let run2: Outcome<Awaited<ReturnType<typeof gov.deleteTenantSystems>>> | undefined
    let callsDuringRun2: Record<string, number> = {}
    lagoSpy?.mockImplementationOnce(async (a: string) => {
      const before = callsBy(spies)
      run2 = await settle(del(gov2, tid, req(11), 'dup-del-2'))
      const after = callsBy(spies)
      callsDuringRun2 = Object.fromEntries(ALL_SYSTEMS.map((k) => [k, (after[k] ?? 0) - (before[k] ?? 0)]))
      return lagoOrig(a)
    })
    const run1 = await settle(del(gov, tid, req(11), 'dup-del-1'))

    expect(callsDuringRun2).toEqual(allCount(0))
    expect(run2?.ok).toBe(true)
    if (run2?.ok) {
      expect(run2.value.completed).toBe(false)
      expect(run2.value.deletedSystems.map((d) => d.system)).not.toContain('lago')
    }
    expect(callsBy(spies)).toEqual(allCount(1))
    expect(run1).toMatchObject({ ok: true, value: { completed: true } })
    expect(await presence(tid)).toEqual(noData())
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  it('1d 崩溃残留在租约内：另一个 runId 同号重跑不调 umami、umami 报 RUNNING 且 attempts 不变；租约过期后同一 runId 再跑才调 umami 1 次并完成', async () => {
    const tid = TEN(4)
    await crashProvisionAtUmami(tid, req(20), 'crash-1d')
    const attemptsBefore = (await stepRow(tid, 'PROVISION', 'umami'))[0]?.attempts

    const spies = spyAll('provisionTenant')
    const r = await settle(provision(gov2, tid, req(20), 'other-1d'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.completed).toBe(false)
      expect(r.value.steps.find((s) => s.system === 'umami')?.status).toBe('RUNNING')
    }
    expect(callsBy(spies)).toEqual(allCount(0))
    expect((await stepRow(tid, 'PROVISION', 'umami'))[0]).toMatchObject({ status: 'RUNNING', attempts: attemptsBefore })
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(0)

    await ageRunning(tid, 'PROVISION', 16)
    const r2 = await provision(gov2, tid, req(20), 'other-1d')
    expect(r2.completed).toBe(true)
    expect(callsBy(spies)).toEqual({ ...allCount(0), umami: 1 })
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })

  it('1e 同一持有者原样再进：崩溃后以同一 workflowKey + runId 立即重跑（租约内）照常调 umami 1 次并 completed:true；别的租户不受影响', async () => {
    const tid = TEN(5)
    const other = TEN(6)
    expect((await provision(gov, other, req(31), 'other-1e')).completed).toBe(true)
    await crashProvisionAtUmami(tid, req(30), 'owner-1e')
    const spies = spyAll('provisionTenant')
    const r = await provision(gov2, tid, req(30), 'owner-1e')
    expect(r.completed).toBe(true)
    expect(callsBy(spies)).toEqual({ ...allCount(0), umami: 1 })
    expect(spies.find(([k]) => k === 'umami')?.[1].mock.calls.map((c) => c[0])).toEqual([tid])
    expect(await mappingStatuses(tid)).toMatchObject({ umami: 'ACTIVE' })
    expect(await mappingStatuses(other)).toEqual(Object.fromEntries(ALL_SYSTEMS.map((k) => [k, 'ACTIVE'])))
  })

  // ================================================================ 2. 删除遇非 ADOPTED 组件

  for (const [i, compStatus] of (['CANDIDATE', 'REJECTED'] as const).entries()) {
    it(`2 删除时 novu 组件为 ${compStatus}：不抛错，novu 进 failedSystems、不调 novu purge，其余 8 个系统清空并置 DELETED，completed:false、无删除审计；恢复 ADOPTED 后同号重跑只补 novu，审计只一次；别的租户不受影响`, async () => {
      const tid = TEN(10 + i * 2)
      const other = TEN(11 + i * 2)
      expect((await provision(gov, tid, req(40 + i * 10), `p2-${i}`)).completed).toBe(true)
      expect((await provision(gov, other, req(41 + i * 10), `po2-${i}`)).completed).toBe(true)
      await setComp('novu', compStatus)
      const spies = spyAll('purgeTenantData')
      const r = await settle(del(gov, tid, req(42 + i * 10), `d2-${i}`))
      expect(r.ok ? 'resolved' : `rejected:${String(r.name)}:${String(r.code)}:${r.message}`).toBe('resolved')
      if (r.ok) {
        expect(r.value.completed).toBe(false)
        expect(r.value.failedSystems).toEqual(['novu'])
        expect([...r.value.deletedSystems.map((d) => d.system)].sort()).toEqual(ALL_SYSTEMS.filter((k) => k !== 'novu'))
      }
      expect(callsBy(spies)).toEqual({ ...allCount(1), novu: 0 })
      expect(await mappingStatuses(tid)).toEqual({ novu: 'ACTIVE' })
      expect(await presence(tid)).toEqual({ ...noData(), novu: true })
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
      // 删除未完成：开户仍被拒（不复活）
      await expect(provision(gov, tid, req(43 + i * 10), `p2-block-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })

      await setComp('novu', 'ADOPTED')
      for (let k = 0; k < 3; k++) {
        const again = await del(gov, tid, req(42 + i * 10), `d2-${i}-rerun-${k}`)
        expect(again.completed).toBe(true)
        expect(again.failedSystems).toEqual([])
      }
      expect(callsBy(spies)).toEqual(allCount(1))
      expect(await presence(tid)).toEqual(noData())
      expect(await liveMappings(tid)).toEqual([])
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
      // 跨租户：乙原样
      expect(await mappingStatuses(other)).toEqual(Object.fromEntries(ALL_SYSTEMS.map((k) => [k, 'ACTIVE'])))
      expect(Object.values(await presence(other)).every(Boolean)).toBe(true)
    })
  }

  // ================================================================ 3. 重复开户外部返回新对象

  it('3 新 requestId 重复开户时 lago 外部返回新编号：映射保持原编号、新编号不进映射，步骤 external_ref 与返回的 externalId 都是原编号，result.orphanExternalIds 含新编号，孤儿审计 1 条；重放不再调外部、不重复审计', async () => {
    const tid = TEN(20)
    expect((await provision(gov, tid, req(60), 'p3-1')).completed).toBe(true)
    const authoritative = (await liveMappings(tid)).find((m) => m.system === 'lago')?.externalId
    expect(authoritative).toBeTruthy()
    const orphan = `lago-dup-${randomBytes(6).toString('hex')}`

    vi.spyOn(suite.billing, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: orphan }))
    const r = await provision(gov, tid, req(61), 'p3-2')
    vi.restoreAllMocks()
    expect(r.completed).toBe(true)
    expect(r.steps.find((s) => s.system === 'lago')).toMatchObject({ status: 'SUCCEEDED', externalId: authoritative })

    const lagoMaps = (await gov.listTenantMappings(P, tid)).filter((m) => m.system === 'lago')
    expect(lagoMaps.map((m) => [m.externalId, m.status])).toEqual([[authoritative, 'ACTIVE']])
    const anyOrphanMap = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM ext_tenant_map WHERE external_id = $1`, [orphan]),
    )
    expect(anyOrphanMap.rows[0]?.c).toBe(0)

    const steps = (await stepRow(tid, 'PROVISION', 'lago')).filter((s) => s.status === 'SUCCEEDED')
    expect(steps).toHaveLength(2)
    const second = steps[1]
    expect(second?.external_ref).toBe(authoritative)
    const result = (typeof second?.result === 'string' ? JSON.parse(second.result) : second?.result) as { orphanExternalIds?: unknown } | null
    expect(Array.isArray(result?.orphanExternalIds)).toBe(true)
    expect(result?.orphanExternalIds as unknown[]).toContain(orphan)

    const audits = await t.db.asPlatform(P, (tx) =>
      tx.query<{ actor_type: string; metadata: Record<string, unknown> }>(
        `SELECT actor_type, metadata FROM audit_log WHERE tenant_id = $1 AND action = 'j5.tenant.orphan_detected'`,
        [tid],
      ),
    )
    expect(audits.rows).toHaveLength(1)
    expect(audits.rows[0]?.actor_type).toBe('SYSTEM')
    expect(audits.rows[0]?.metadata).toMatchObject({ requestId: req(61), system: 'lago', externalId: authoritative, orphanExternalId: orphan })

    // 重放多次只生效一次
    const spies = spyAll('provisionTenant')
    for (let i = 0; i < 2; i++) {
      const again = await provision(gov, tid, req(61), `p3-2-replay-${i}`)
      expect(again.completed).toBe(true)
      expect(again.steps.find((s) => s.system === 'lago')?.externalId).toBe(authoritative)
    }
    expect(callsBy(spies)).toEqual(allCount(0))
    expect(await auditCount(tid, 'j5.tenant.orphan_detected')).toBe(1)
  })

  it('3 外部返回的编号与映射一致（正常幂等）时不记孤儿、不写孤儿审计；别的租户的映射编号不受影响', async () => {
    const tid = TEN(21)
    const other = TEN(22)
    expect((await provision(gov, tid, req(70), 'p3n-1')).completed).toBe(true)
    expect((await provision(gov, other, req(71), 'p3n-o')).completed).toBe(true)
    const before = await liveMappings(other)
    const r = await provision(gov, tid, req(72), 'p3n-2')
    expect(r.completed).toBe(true)
    for (const s of (await stepRow(tid, 'PROVISION', 'lago')).filter((x) => x.status === 'SUCCEEDED')) {
      const res = (typeof s.result === 'string' ? JSON.parse(s.result) : s.result) as { orphanExternalIds?: unknown[] } | null
      expect(res?.orphanExternalIds ?? []).toEqual([])
    }
    expect(await auditCount(tid, 'j5.tenant.orphan_detected')).toBe(0)
    expect(await liveMappings(other)).toEqual(before)
  })

  // ================================================================ 4. R3 同号重跑收敛

  it('4 R3 删除后仍有非 DELETED 映射的系统（已采用但不在受管清单的 mautic）必须列进 failedSystems：completed:false 时 failedSystems 不为空且恰为 [mautic]；重放结果一致，不写删除审计', async () => {
    const tid = TEN(25)
    await gov.registerComponentDecision(P, {
      key: 'mautic',
      name: 'Mautic',
      capability: '营销自动化（验收用的非受管已采用系统）',
      kind: 'SYSTEM',
      status: 'ADOPTED',
      phase: 'R3',
      purpose: '验收：受管清单之外的已采用系统',
      repoUrl: 'https://github.com/mautic/mautic',
      licenseSpdx: 'GPL-3.0-only',
      stars: 7000,
      decisionReason: '验收测试登记',
      version: '5.0.0',
      versionReleasedAt: new Date('2026-06-01T00:00:00.000Z'),
      pinnedAt: new Date('2026-07-01T00:00:00.000Z'),
      imageDigest: `sha256:${'7a3f9c1e5b'.repeat(6)}d2e4`,
      stateful: true,
      maxDataLevel: 'INTERNAL',
      owner: 'acceptance-owner',
      exitPlan: '验收用',
    })
    expect((await provision(gov, tid, req(80), 'p4-1')).completed).toBe(true)
    // 构造 mautic 的历史映射（经一次成功的 PROVISION 步骤支撑）
    await t.db.asPlatform(P, async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key) VALUES ($1, $2, 'PROVISION', 'mautic', $3) RETURNING id`,
        [tid, req(81), `prov:${tid}:${req(81)}:mautic`],
      )
      const id = ins.rows[0]?.id
      await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [id])
      await tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', external_ref = 'mautic-x' WHERE id = $1`, [id])
      await tx.query(`INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id) VALUES ($1, 'mautic', 'TENANT', $2, $3)`, [
        tid,
        `mautic-${tid}`,
        id,
      ])
    })

    for (let i = 0; i < 3; i++) {
      const d = await del(gov, tid, req(82), `d4-${i}`)
      expect(d.completed).toBe(false)
      expect(d.failedSystems).toEqual(['mautic'])
      expect(d.completed).toBe(d.failedSystems.length === 0)
    }
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
    expect(await presence(tid)).toEqual(noData())
    await setComp('mautic', 'RETIRED')
  })

  it('4 R3 部分失败后同号重跑收敛（回归）：lago 首次 purge 抛错 → failedSystems 恰为 [lago]、completed:false；重跑 completed:true、failedSystems 为空、只补调 lago；删除审计 1 条', async () => {
    const tid = TEN(26)
    expect((await provision(gov, tid, req(90), 'p4b-1')).completed).toBe(true)
    const spies = spyAll('purgeTenantData')
    spies
      .find(([k]) => k === 'lago')?.[1]
      .mockImplementationOnce(async () => {
        throw new Error('模拟 lago 超时')
      })
    const d1 = await del(gov, tid, req(91), 'd4b-1')
    expect(d1.completed).toBe(false)
    expect(d1.failedSystems).toEqual(['lago'])
    const d2 = await del(gov, tid, req(91), 'd4b-2')
    expect(d2.completed).toBe(true)
    expect(d2.failedSystems).toEqual([])
    expect(callsBy(spies)).toEqual({ ...allCount(1), lago: 2 })
    expect(await presence(tid)).toEqual(noData())
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })
})
