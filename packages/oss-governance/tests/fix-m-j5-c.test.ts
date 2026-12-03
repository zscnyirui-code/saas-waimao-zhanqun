// FIX-M-J5-C 独立验收测试（非实现方编写，J2-03）：对应 docs/engineering/specs/FIX-M-J5-C.md 的 C1–C9。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 写法约定（与已锁定的第四、五轮测试一致）：
// - “并发交错”用适配器 mock：在 A 的外部调用里同步跑完 B（PGlite 单连接串行，B 只能在 A 的两个事务之间运行）。
// - “崩溃残留”用包一层 db 的 asSystem 在记结果的事务前抛错；“超租约”与“残留映射”用表属主 t.admin 临时关触发器构造历史数据。
// - 每个用例使用独立的租户编号与 requestId（uuid）。
// - 只断言规格写明的可观察行为；C4 的 64 位哈希锁键是规格点名的实现约束，用包一层 tx 记录 SQL 的方式核对。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import { SYSTEM_STAFF_ID } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c5${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c5`
const STAFF = 'e8c00000-2222-4000-8000-000000000009'
const MEMBER = (n: number) => `e8c00000-1111-4000-8000-${String(n).padStart(12, '0')}`
const req = (n: number) => `a8c00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 独立验收核验' }
const TENANT_COUNT = 60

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
const pickBySystem = new Map(SYSTEM_ADAPTERS)

type GovOpts = Parameters<typeof createPgOssGovernanceService>[0]
type AbandonInput = { tenantId: string; requestId: string; action: string; reason: string }
type AbandonFn = (ctx: typeof P, input: AbandonInput) => Promise<{ abandonedSystems: readonly string[] }>

interface StepRow {
  id: string
  system: string
  status: string
  attempts: number
  idempotency_key: string
  external_ref: string | null
  last_error: string | null
  request_id: string
}

describe('FIX-M-J5-C：步骤接管与结果围栏、删除遇非采用组件、重复开户与孤儿、请求核对无窗口、审计去重、删除收敛、恢复覆盖、放弃过期步骤、外部调用超时（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  const makeGov = (opts: GovOpts & { externalCallTimeoutMs?: number }) => createPgOssGovernanceService(opts as GovOpts)

  // ---------------------------------------------------------------- 通用查询
  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  // 平台程序（系统员工账号）写的、针对某个请求的审计行数
  const systemAuditCount = async (tenantId: string, action: string, requestId: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM audit_log
          WHERE tenant_id = $1 AND action = $2 AND metadata->>'requestId' = $3 AND actor_type = 'SYSTEM' AND staff_id = $4`,
        [tenantId, action, requestId, SYSTEM_STAFF_ID],
      ),
    )
    return r.rows[0]?.c ?? -1
  }
  const steps = async (tenantId: string, action: string, system?: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<StepRow>(
          `SELECT id, system, status, attempts, idempotency_key, external_ref, last_error, request_id::text AS request_id
             FROM provision_run
            WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR system = $3) AND ($4::uuid IS NULL OR request_id = $4)
            ORDER BY system`,
          [tenantId, action, system ?? null, requestId ?? null],
        ),
      )
    ).rows
  const rowsForRequest = async (requestId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ tenant_id: string; action: string; system: string }>(
          `SELECT tenant_id::text AS tenant_id, action, system FROM provision_run WHERE request_id = $1 ORDER BY system`,
          [requestId],
        ),
      )
    ).rows
  const setComp = (key: string, status: string) => t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = $2 WHERE key = $1`, [key, status]))

  // ---------------------------------------------------------------- 编排入口
  const provision = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const suspend = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '欠费冻结' })
  const resume = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'RESUME' })
  const abandon = (input: AbandonInput) => (gov as unknown as { abandonStaleSteps: AbandonFn }).abandonStaleSteps(P, input)

  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)
  const callsFor = (spies: readonly (readonly [string, { mock: { calls: unknown[][] } }])[], tenantId: string) =>
    spies.reduce((n, [, s]) => n + s.mock.calls.filter((c) => c[0] === tenantId).length, 0)
  const settle = <T>(p: Promise<T>) =>
    p.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )

  // 开户崩溃：umami 外部调用抛错（未建出对象），记失败的事务前进程死掉 → umami 停在 RUNNING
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
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
      killNext = true
      throw new Error('模拟外部超时')
    })
    await expect(provision(tenantId, requestId, runId, crashingGov)).rejects.toThrow('模拟开户进程崩溃')
    vi.restoreAllMocks()
    expect((await steps(tenantId, 'PROVISION')).filter((r) => r.status !== 'SUCCEEDED').map((r) => `${r.system}:${r.status}`)).toEqual(['umami:RUNNING'])
  }

  // 表属主临时关触发器，把本租户 RUNNING 的步骤开始时间改到 minutesAgo 分钟前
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
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ age_s: number }>(
        `SELECT extract(epoch FROM (now() - started_at))::float8 AS age_s FROM provision_run WHERE tenant_id = $1 AND action = $2 AND status = 'RUNNING'`,
        [tenantId, action],
      ),
    )
    expect(r.rows.length).toBeGreaterThan(0)
    for (const row of r.rows) expect(row.age_s).toBeGreaterThan((minutesAgo - 1) * 60)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from(
      { length: TENANT_COUNT },
      (_, i) => `('${TEN(i + 1)}','fixj5c-${i + 1}','FixJ5 C ${i + 1} Ltd','测试商户','MY','lighting','1.0')`,
    ).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF}','fixj5c-staff@platform.example','运维',now()),
        ('${MEMBER(1)}','fixj5c-owner-1@example.com','商户所有者一',now()),
        ('${MEMBER(2)}','fixj5c-owner-2@example.com','商户所有者二',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${TEN(30)}','${MEMBER(1)}','OWNER'), ('${TEN(31)}','${MEMBER(2)}','OWNER');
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

  // ================================================================ C1 步骤接管与结果围栏

  it('C1 开户交错：A 在 umami 外部调用中，同号 B 接管并完成；A 不写结果（umami 记 RUNNING、error 含“接管”、completed:false）；最终一条映射、external_ref 是 B 的结果；幂等键不变；重放只生效一次', async () => {
    const tid = TEN(1)
    const r = req(1)
    const spy = vi.spyOn(suite.analytics, 'provisionTenant')
    let seenA: StepRow | undefined
    let bOut: Awaited<ReturnType<typeof provision>> | undefined
    let bErr: unknown
    spy.mockImplementationOnce(async () => {
      seenA = (await steps(tid, 'PROVISION', 'umami'))[0]
      try {
        bOut = await provision(tid, r, 'c1p-b')
      } catch (err) {
        bErr = err
      }
      return { externalOrgId: `umami-late-${tid}` }
    })
    const aOut = await provision(tid, r, 'c1p-a')

    expect(bErr).toBeUndefined()
    expect(bOut?.completed).toBe(true)
    const bUmami = bOut?.steps.find((s) => s.system === 'umami')
    expect(bUmami?.status).toBe('SUCCEEDED')

    expect(aOut.completed).toBe(false)
    const aUmami = aOut.steps.find((s) => s.system === 'umami')
    expect(aUmami?.status).toBe('RUNNING')
    expect(aUmami?.error ?? '').toContain('接管')

    // 外部调用沿用原幂等键：两次调用同一个 key，也就是步骤上的 idempotency_key
    expect(spy.mock.calls.length).toBe(2)
    const row = (await steps(tid, 'PROVISION', 'umami'))[0]
    expect(spy.mock.calls[0]?.[1]).toBe(row?.idempotency_key)
    expect(spy.mock.calls[1]?.[1]).toBe(row?.idempotency_key)

    // 接管：attempts 加一；结果是接管者的
    expect(seenA?.status).toBe('RUNNING')
    expect(row?.status).toBe('SUCCEEDED')
    expect(row?.attempts).toBe((seenA?.attempts ?? 0) + 1)
    expect(row?.external_ref).toBe(bUmami?.externalId)
    expect(row?.external_ref).not.toBe(`umami-late-${tid}`)
    const umamiMaps = (await liveMappings(tid)).filter((m) => m.system === 'umami')
    expect(umamiMaps.map((m) => ({ externalId: m.externalId, lastRunId: m.lastRunId, status: m.status }))).toEqual([
      { externalId: row?.external_ref, lastRunId: row?.id, status: 'ACTIVE' },
    ])
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)

    for (let i = 0; i < 2; i++) expect((await provision(tid, r, `c1p-replay-${i}`)).completed).toBe(true)
    expect(spy.mock.calls.length).toBe(2)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })

  it('C1 开户接管不论租约是否过期：租约内的 RUNNING 残留被同号重跑时 attempts 加一、started_at 刷新为 now()，沿用原幂等键', async () => {
    const tid = TEN(2)
    const r = req(2)
    await crashProvisionAtUmami(tid, r, 'c1l-crash')
    await ageRunning(tid, 'PROVISION', 5)
    const before = (await steps(tid, 'PROVISION', 'umami'))[0]
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    let seen: { attempts: number; age_s: number } | undefined
    let keyUsed: string | undefined
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      keyUsed = k
      const q = await t.db.asPlatform(P, (tx) =>
        tx.query<{ attempts: number; age_s: number }>(
          `SELECT attempts, extract(epoch FROM (now() - started_at))::float8 AS age_s FROM provision_run WHERE tenant_id = $1 AND action = 'PROVISION' AND system = 'umami'`,
          [tid],
        ),
      )
      seen = q.rows[0]
      return orig(a, k)
    })
    const p = await provision(tid, r, 'c1l-rerun')
    expect(p.completed).toBe(true)
    expect(seen?.attempts).toBe((before?.attempts ?? 0) + 1)
    expect(seen?.age_s).toBeLessThanOrEqual(60)
    expect(keyUsed).toBe(before?.idempotency_key)
  })

  it('C1 停用交错：A 在 umami suspendTenant 中，同号 B 接管并完成；A 把 umami 记入 failedSystems、completed:false；映射 SUSPENDED 指向接管后的步骤；审计只一条', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(3), 'c1s-p')).completed).toBe(true)
    const r = req(4)
    const spy = vi.spyOn(suite.analytics, 'suspendTenant')
    let seenA: StepRow | undefined
    let bOut: Awaited<ReturnType<typeof suspend>> | undefined
    let bErr: unknown
    spy.mockImplementationOnce(async () => {
      seenA = (await steps(tid, 'SUSPEND', 'umami'))[0]
      try {
        bOut = await suspend(tid, r, 'c1s-b')
      } catch (err) {
        bErr = err
      }
    })
    const aOut = await settle(suspend(tid, r, 'c1s-a'))

    expect(bErr).toBeUndefined()
    expect(bOut?.completed).toBe(true)
    expect(bOut?.failedSystems).toEqual([])
    expect(aOut.ok).toBe(true)
    if (aOut.ok) {
      expect(aOut.value.completed).toBe(false)
      expect(aOut.value.failedSystems).toContain('umami')
    }
    const row = (await steps(tid, 'SUSPEND', 'umami'))[0]
    expect(row?.status).toBe('SUCCEEDED')
    expect(row?.attempts).toBe((seenA?.attempts ?? 0) + 1)
    const umamiMap = (await liveMappings(tid)).find((m) => m.system === 'umami')
    expect(umamiMap?.status).toBe('SUSPENDED')
    expect(umamiMap?.lastRunId).toBe(row?.id)
    expect(await mappingStatuses(tid)).toEqual(allStatus('SUSPENDED'))
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)

    for (let i = 0; i < 2; i++) expect((await suspend(tid, r, `c1s-replay-${i}`)).completed).toBe(true)
    expect(spy.mock.calls.length).toBe(2)
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)
  })

  it('C1 删除交错：A 在 umami purgeTenantData 中，同号 B 接管并完成；A 把 umami 记入 failedSystems、completed:false、不抛原始错误；外部全清、删除审计只一条', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(5), 'c1d-p')).completed).toBe(true)
    const r = req(6)
    const orig = suite.analytics.purgeTenantData.bind(suite.analytics)
    let bOut: Awaited<ReturnType<typeof del>> | undefined
    let bErr: unknown
    vi.spyOn(suite.analytics, 'purgeTenantData').mockImplementationOnce(async (a: string) => {
      try {
        bOut = await del(tid, r, 'c1d-b')
      } catch (err) {
        bErr = err
      }
      return orig(a)
    })
    const aOut = await settle(del(tid, r, 'c1d-a'))

    expect(bErr).toBeUndefined()
    expect(bOut?.completed).toBe(true)
    expect(aOut.ok).toBe(true)
    if (aOut.ok) {
      expect(aOut.value.completed).toBe(false)
      expect(aOut.value.failedSystems).toContain('umami')
    }
    const row = (await steps(tid, 'DELETE', 'umami'))[0]
    expect(row?.status).toBe('SUCCEEDED')
    expect(await presence(tid)).toEqual(noData())
    expect(await liveMappings(tid)).toEqual([])
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

    for (let i = 0; i < 2; i++) expect((await del(tid, r, `c1d-replay-${i}`)).completed).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  // ================================================================ C2 删除遇到组件不在采用或退出状态

  for (const [n, badStatus, fixStatus] of [
    [5, 'CANDIDATE', 'RETIRED'],
    [6, 'REJECTED', 'ADOPTED'],
  ] as const) {
    it(`C2 umami 组件为 ${badStatus} 时删除：不抛错，umami 进 failedSystems、不调它的 purge、不建它的 DELETE 步骤，其余 8 个系统照常清理；改回 ${fixStatus} 后同号重跑 completed:true、审计只一条`, async () => {
      const tid = TEN(n)
      const r = req(10 + n)
      expect((await provision(tid, req(20 + n), `c2-p-${n}`)).completed).toBe(true)
      await setComp('umami', badStatus)

      const purgeSpies = spyAll('purgeTenantData')
      const first = await settle(del(tid, r, `c2-d1-${n}`))
      expect(first.ok).toBe(true)
      if (first.ok) {
        expect(first.value.completed).toBe(false)
        expect(first.value.failedSystems).toEqual(['umami'])
      }
      for (const [key, spy] of purgeSpies) {
        expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: key === 'umami' ? [] : [tid] })
      }
      const delSteps = await steps(tid, 'DELETE')
      expect(delSteps.map((s) => `${s.system}:${s.status}`)).toEqual(ALL_SYSTEMS.filter((k) => k !== 'umami').map((k) => `${k}:SUCCEEDED`))
      expect(await mappingStatuses(tid)).toEqual({ umami: 'ACTIVE' })
      expect(await presence(tid)).toEqual({ ...noData(), umami: true })
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)

      await setComp('umami', fixStatus)
      const second = await del(tid, r, `c2-d2-${n}`)
      expect(second.failedSystems).toEqual([])
      expect(second.completed).toBe(true)
      expect(await presence(tid)).toEqual(noData())
      expect(await liveMappings(tid)).toEqual([])
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

      for (let i = 0; i < 2; i++) expect((await del(tid, r, `c2-replay-${n}-${i}`)).completed).toBe(true)
      expect(purgeSpies.find(([k]) => k === 'umami')?.[1].mock.calls.length).toBe(1)
      expect(totalCalls(purgeSpies)).toBe(ALL_SYSTEMS.length)
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
    })
  }

  // ================================================================ C3 重复开户与外部孤儿对象

  it('C3a 已有 ACTIVE 映射时用新 requestId 开户：不调外部，步骤 SUCCEEDED 且 external_ref 等于已有映射；映射不变；只缺映射的系统才调外部；别的租户不受影响', async () => {
    const tid = TEN(7)
    const other = TEN(8)
    // 第一次：umami 外部抛错且未建对象 → 只有 8 个系统有映射
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
      throw new Error('模拟 umami 外部失败')
    })
    expect((await provision(tid, req(30), 'c3a-p1')).completed).toBe(false)
    vi.restoreAllMocks()
    const before = await liveMappings(tid)
    expect(before.map((m) => m.system).sort()).toEqual(ALL_SYSTEMS.filter((k) => k !== 'umami'))

    const provSpies = spyAll('provisionTenant')
    const second = await provision(tid, req(31), 'c3a-p2')
    expect(second.completed).toBe(true)
    for (const [key, spy] of provSpies) {
      expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: key === 'umami' ? [tid] : [] })
    }
    const after = await liveMappings(tid)
    const byBefore = new Map(before.map((m) => [m.system, m]))
    for (const m of after) {
      const old = byBefore.get(m.system)
      if (old) expect({ id: m.id, externalId: m.externalId, lastRunId: m.lastRunId, status: m.status }).toEqual({ id: old.id, externalId: old.externalId, lastRunId: old.lastRunId, status: 'ACTIVE' })
    }
    expect(after.length).toBe(ALL_SYSTEMS.length)
    const req2Steps = await steps(tid, 'PROVISION', undefined, req(31))
    expect(req2Steps.length).toBe(ALL_SYSTEMS.length)
    const extBySystem = new Map(after.map((m) => [m.system, m.externalId]))
    for (const s of req2Steps) {
      expect({ system: s.system, status: s.status, ref: s.external_ref }).toEqual({ system: s.system, status: 'SUCCEEDED', ref: extBySystem.get(s.system) })
    }

    // 第三个新请求：全都有映射，一次外部调用都没有
    const third = await provision(tid, req(32), 'c3a-p3')
    expect(third.completed).toBe(true)
    expect(callsFor(provSpies, tid)).toBe(1)

    // 跨租户：别的租户首次开户照常对 9 个系统各调用一次
    const o = await provision(other, req(33), 'c3a-other')
    expect(o.completed).toBe(true)
    expect(callsFor(provSpies, other)).toBe(ALL_SYSTEMS.length)
  })

  it('C3b 已有 SUSPENDED 映射时开户：不调外部，各系统步骤 FAILED 且 error 含“停用”，completed:false；映射仍 SUSPENDED；重放仍不调外部', async () => {
    const tid = TEN(9)
    expect((await provision(tid, req(34), 'c3b-p1')).completed).toBe(true)
    expect((await suspend(tid, req(35), 'c3b-s')).completed).toBe(true)

    const provSpies = spyAll('provisionTenant')
    for (let i = 0; i < 2; i++) {
      const p = await provision(tid, req(36), `c3b-p2-${i}`)
      expect(p.completed).toBe(false)
      expect(p.steps.length).toBe(ALL_SYSTEMS.length)
      for (const s of p.steps) {
        expect({ system: s.system, status: s.status, hasHint: (s.error ?? '').includes('停用') }).toEqual({ system: s.system, status: 'FAILED', hasHint: true })
      }
    }
    expect(totalCalls(provSpies)).toBe(0)
    for (const s of await steps(tid, 'PROVISION', undefined, req(36))) {
      expect(s.status).toBe('FAILED')
      expect(s.last_error ?? '').toContain('停用')
    }
    expect(await mappingStatuses(tid)).toEqual(allStatus('SUSPENDED'))
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })

  it('C3c 外部调用期间另一次开户先为 umami 建好映射，本次返回编号不同：本次步骤 FAILED 且 last_error 含孤儿编号；写一条 orphan_detected 审计（system/orphanExternalId/existingExternalId/requestId）；已有映射不变', async () => {
    const tid = TEN(10)
    const ra = req(37)
    const rb = req(38)
    const orphanId = `umami-orphan-${tid}`
    let bOut: Awaited<ReturnType<typeof provision>> | undefined
    let bErr: unknown
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
      try {
        bOut = await provision(tid, rb, 'c3c-b')
      } catch (err) {
        bErr = err
      }
      return { externalOrgId: orphanId }
    })
    const aOut = await settle(provision(tid, ra, 'c3c-a'))

    expect(bErr).toBeUndefined()
    expect(bOut?.completed).toBe(true)
    const existing = (await liveMappings(tid)).filter((m) => m.system === 'umami')
    expect(existing.length).toBe(1)
    const existingId = existing[0]?.externalId
    expect(existingId).not.toBe(orphanId)
    expect(existing[0]?.lastRunId).toBe((await steps(tid, 'PROVISION', 'umami', rb))[0]?.id)

    expect(aOut.ok).toBe(true)
    if (aOut.ok) {
      expect(aOut.value.completed).toBe(false)
      expect(aOut.value.steps.find((s) => s.system === 'umami')?.status).toBe('FAILED')
    }
    const aRow = (await steps(tid, 'PROVISION', 'umami', ra))[0]
    expect(aRow?.status).toBe('FAILED')
    expect(aRow?.last_error ?? '').toContain(orphanId)

    const orphanAudits = await t.db.asPlatform(P, (tx) =>
      tx.query<{ metadata: Record<string, unknown>; actor_type: string }>(
        `SELECT metadata, actor_type FROM audit_log WHERE tenant_id = $1 AND action = 'j5.tenant.orphan_detected'`,
        [tid],
      ),
    )
    expect(orphanAudits.rows.length).toBe(1)
    expect(orphanAudits.rows[0]?.metadata).toMatchObject({ system: 'umami', orphanExternalId: orphanId, existingExternalId: existingId, requestId: ra })
  })

  it('C3c 外部返回编号与已建映射相同：按成功处理，completed:true，不写 orphan_detected 审计', async () => {
    const tid = TEN(11)
    const ra = req(39)
    const rb = req(40)
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    let bOut: Awaited<ReturnType<typeof provision>> | undefined
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      bOut = await provision(tid, rb, 'c3s-b')
      return orig(a, k)
    })
    const aOut = await provision(tid, ra, 'c3s-a')
    expect(bOut?.completed).toBe(true)
    expect(aOut.completed).toBe(true)
    const aRow = (await steps(tid, 'PROVISION', 'umami', ra))[0]
    const map = (await liveMappings(tid)).filter((m) => m.system === 'umami')
    expect(map.length).toBe(1)
    expect(aRow?.status).toBe('SUCCEEDED')
    expect(aRow?.external_ref).toBe(map[0]?.externalId)
    expect(await auditCount(tid, 'j5.tenant.orphan_detected')).toBe(0)
  })

  // ================================================================ C4 请求核对无窗口；数据库错误映射为 AppError

  it('C4 B 的范围核对之后、插入之前，另一租户 A 用同一 requestId 完成整次开户：B 得到 idempotency_conflict，B 不留任何步骤、不调外部', async () => {
    const tA = TEN(12)
    const tB = TEN(13)
    const r = req(41)
    let calls = 0
    let injected = false
    let aCompleted: boolean | undefined
    const wrapped = Object.create(t.db) as typeof t.db
    wrapped.asSystem = (async (ctx: unknown, fn: unknown) => {
      calls += 1
      if (calls >= 2 && !injected) {
        // 只在 B 还没为该 requestId 留下任何步骤时注入（B 的第一次事务是范围核对）
        if ((await rowsForRequest(r)).length === 0) {
          injected = true
          aCompleted = (await provision(tA, r, 'c4-a')).completed
        } else {
          injected = true // 插入与核对在 B 的第一个事务里就已完成，不存在可注入的窗口
        }
      }
      return (t.db.asSystem as (c: unknown, f: unknown) => Promise<unknown>)(ctx, fn)
    }) as typeof t.db.asSystem
    const govB = createPgOssGovernanceService({ db: wrapped, suite })
    const provSpies = spyAll('provisionTenant')
    const bOut = await settle(provision(tB, r, 'c4-b', govB))

    if (aCompleted !== undefined) {
      expect(aCompleted).toBe(true)
      expect(bOut.ok).toBe(false)
      if (!bOut.ok) {
        expect(bOut.error).toBeInstanceOf(AppError)
        expect(bOut.error).toMatchObject({ code: 'idempotency_conflict' })
      }
      expect(callsFor(provSpies, tB)).toBe(0)
      const rows = await rowsForRequest(r)
      expect(rows.length).toBe(ALL_SYSTEMS.length)
      expect(rows.every((x) => x.tenant_id === tA && x.action === 'PROVISION')).toBe(true)
      expect(await liveMappings(tB)).toEqual([])
    } else {
      // B 在同一事务里核对并插入：A 之后用同号开户必须被拒，且不留步骤、不调外部
      expect(bOut.ok).toBe(true)
      const aOut = await settle(provision(tA, r, 'c4-a-late'))
      expect(aOut.ok).toBe(false)
      if (!aOut.ok) expect(aOut.error).toMatchObject({ code: 'idempotency_conflict' })
      expect(callsFor(provSpies, tA)).toBe(0)
      expect((await rowsForRequest(r)).every((x) => x.tenant_id === tB)).toBe(true)
    }
  })

  it('C4 同一 requestId 用于别的动作：停用抛 idempotency_conflict，不建 SUSPEND 步骤、不调外部 suspendTenant', async () => {
    const tid = TEN(14)
    const r = req(42)
    expect((await provision(tid, r, 'c4x-p')).completed).toBe(true)
    const suspSpies = spyAll('suspendTenant')
    const s = await settle(suspend(tid, r, 'c4x-s'))
    expect(s.ok).toBe(false)
    if (!s.ok) {
      expect(s.error).toBeInstanceOf(AppError)
      expect(s.error).toMatchObject({ code: 'idempotency_conflict' })
    }
    expect(totalCalls(suspSpies)).toBe(0)
    expect(await steps(tid, 'SUSPEND')).toEqual([])
  })

  it('C4 触发器拒绝（P0001，组件在目标核对后被改为 CANDIDATE）不外冒原始错误：要么抛 AppError(invalid_state)，要么按该系统失败返回且 completed 不为 true', async () => {
    const tid = TEN(15)
    let calls = 0
    const wrapped = Object.create(t.db) as typeof t.db
    wrapped.asSystem = (async (ctx: unknown, fn: unknown) => {
      calls += 1
      if (calls === 2) await setComp('umami', 'CANDIDATE')
      return (t.db.asSystem as (c: unknown, f: unknown) => Promise<unknown>)(ctx, fn)
    }) as typeof t.db.asSystem
    const g = createPgOssGovernanceService({ db: wrapped, suite })
    const out = await settle(provision(tid, req(43), 'c4t-p', g))
    if (out.ok) {
      expect(out.value.completed).toBe(false)
      expect(out.value.steps.find((s) => s.system === 'umami')?.status).not.toBe('SUCCEEDED')
    } else {
      expect(out.error).toBeInstanceOf(AppError)
      expect(out.error).toMatchObject({ code: 'invalid_state' })
    }
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
  })

  it('C4 唯一约束冲突（23505，外部返回的编号已挂在别的租户名下）不外冒原始错误：要么抛 AppError(idempotency_conflict)，要么按该系统失败返回；别的租户的映射不变', async () => {
    const owner = TEN(16)
    const intruder = TEN(17)
    expect((await provision(owner, req(44), 'c4u-owner')).completed).toBe(true)
    const ownerUmami = (await liveMappings(owner)).find((m) => m.system === 'umami')
    expect(ownerUmami).toBeDefined()
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: ownerUmami?.externalId ?? 'x' }))
    const out = await settle(provision(intruder, req(45), 'c4u-intruder'))
    if (out.ok) {
      expect(out.value.completed).toBe(false)
      expect(out.value.steps.find((s) => s.system === 'umami')?.status).not.toBe('SUCCEEDED')
    } else {
      expect(out.error).toBeInstanceOf(AppError)
      expect(out.error).toMatchObject({ code: 'idempotency_conflict' })
    }
    expect((await liveMappings(intruder)).some((m) => m.system === 'umami')).toBe(false)
    const ownerAfter = (await liveMappings(owner)).find((m) => m.system === 'umami')
    expect({ id: ownerAfter?.id, externalId: ownerAfter?.externalId, status: ownerAfter?.status }).toEqual({
      id: ownerUmami?.id,
      externalId: ownerUmami?.externalId,
      status: 'ACTIVE',
    })
  })

  it('C4 租户级咨询锁的键用 64 位哈希（hashtextextended），不再用 32 位 hashtext', async () => {
    const tid = TEN(18)
    const sqlLog: string[] = []
    const wrapped = Object.create(t.db) as typeof t.db
    wrapped.asSystem = (async (ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      (t.db.asSystem as (c: unknown, f: (tx: unknown) => Promise<unknown>) => Promise<unknown>)(ctx, (tx: unknown) => {
        const inner = tx as { query: (text: string, params?: unknown[]) => Promise<unknown> }
        return fn({
          ...(tx as object),
          query: (text: string, params?: unknown[]) => {
            sqlLog.push(text)
            return inner.query(text, params)
          },
        })
      })) as unknown as typeof t.db.asSystem
    const g = createPgOssGovernanceService({ db: wrapped, suite })
    expect((await provision(tid, req(46), 'c4h-p', g)).completed).toBe(true)
    expect((await del(tid, req(47), 'c4h-d', g)).completed).toBe(true)
    const lockSql = sqlLog.filter((s) => /pg_advisory/i.test(s))
    expect(lockSql.length).toBeGreaterThan(0)
    expect(lockSql.some((s) => /hashtextextended\s*\(/i.test(s))).toBe(true)
    expect(lockSql.filter((s) => /\bhashtext\s*\(/i.test(s))).toEqual([])
  })

  // ================================================================ C5 成功审计去重只认系统写入方

  it('C5 商户成员不能冒用系统员工账号写审计（staff_id 被库拒绝）', async () => {
    const tid = TEN(30)
    await expect(
      t.db.asTenant({ tenantId: tid, userId: MEMBER(1), actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id, staff_id, metadata) VALUES ($1, 'SYSTEM', 'j5.tenant.provisioned', 'tenant', $1, $2, $3::jsonb)`,
          [tid, SYSTEM_STAFF_ID, JSON.stringify({ requestId: req(50) })],
        ),
      ),
    ).rejects.toThrow()
  })

  it('C5 商户预先伪造同名成功审计（actor_type SYSTEM）：开户、停用、恢复、删除仍各写一条平台审计，伪造的删除审计不当作墓碑；重放不重复写', async () => {
    const tid = TEN(31)
    const ctx = { tenantId: tid, userId: MEMBER(2), actor: 'MEMBER' as const }
    const plan = [
      ['j5.tenant.provisioned', req(51)],
      ['j5.tenant.suspended', req(52)],
      ['j5.tenant.resumed', req(53)],
      ['j5.tenant.deleted', req(54)],
    ] as const
    for (const [action, r] of plan) {
      await t.db.asTenant(ctx, (tx) =>
        tx.query(`INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id, metadata) VALUES ($1, 'SYSTEM', $2, 'tenant', $1, $3::jsonb)`, [
          tid,
          action,
          JSON.stringify({ requestId: r, systemCount: 9, deletedCount: 9 }),
        ]),
      )
      expect(await auditCount(tid, action)).toBe(1)
      expect(await systemAuditCount(tid, action, r)).toBe(0)
    }

    for (let i = 0; i < 2; i++) {
      const p = await provision(tid, req(51), `c5-p-${i}`)
      expect(p.completed).toBe(true)
      expect((await suspend(tid, req(52), `c5-s-${i}`)).completed).toBe(true)
      expect((await resume(tid, req(53), `c5-r-${i}`)).completed).toBe(true)
    }
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
    for (let i = 0; i < 2; i++) expect((await del(tid, req(54), `c5-d-${i}`)).completed).toBe(true)
    expect(await presence(tid)).toEqual(noData())

    for (const [action, r] of plan) {
      expect({ action, system: await systemAuditCount(tid, action, r) }).toEqual({ action, system: 1 })
      expect({ action, total: await auditCount(tid, action) }).toEqual({ action, total: 2 })
    }
  })

  // ================================================================ C6 删除同号重跑收敛

  it('C6 删除各步骤都成功但仍有非 DELETED 映射：第一次 completed:false 且该系统在 failedSystems；同号重跑再清理并复核，残留映射置 DELETED（last_run_id 指向该系统 DELETE 步骤），completed:true，审计只一条', async () => {
    const tid = TEN(19)
    const r = req(60)
    expect((await provision(tid, req(61), 'c6-p')).completed).toBe(true)
    const kinds = new Map((await liveMappings(tid)).map((m) => [m.system, m.objectKind]))

    // 第 9 次 purge 之前：给第 1 个已清理完的系统造一条残留映射（表属主关触发器），并在外部重新留下数据
    const order: string[] = []
    let residual = ''
    for (const [key, pick] of SYSTEM_ADAPTERS) {
      const adapter = pick(suite)
      const orig = adapter.purgeTenantData.bind(adapter)
      vi.spyOn(adapter, 'purgeTenantData').mockImplementation(async (a: string) => {
        order.push(key)
        if (order.length === ALL_SYSTEMS.length && residual === '') {
          residual = order[0] ?? ''
          const kind = kinds.get(residual)
          await t.admin.exec(`ALTER TABLE ext_tenant_map DISABLE TRIGGER ext_tenant_map_guard;
            SET ROLE app_platform;
            INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, status, last_run_id)
            SELECT '${tid}', '${residual}', '${kind}', '${residual}-residual-${tid}', 'ACTIVE', id
              FROM provision_run WHERE tenant_id = '${tid}' AND action = 'PROVISION' AND system = '${residual}';
            RESET ROLE;
            ALTER TABLE ext_tenant_map ENABLE TRIGGER ext_tenant_map_guard;`)
          await pickBySystem.get(residual)?.(suite).provisionTenant(tid, `residual-${tid}`)
        }
        return orig(a)
      })
    }

    const first = await del(tid, r, 'c6-d1')
    expect(residual).not.toBe('')
    expect((await liveMappings(tid)).map((m) => `${m.system}:${m.status}`)).toEqual([`${residual}:ACTIVE`])
    expect(first.completed).toBe(false)
    expect(first.failedSystems.length).toBeGreaterThan(0)
    expect(first.failedSystems).toContain(residual)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
    vi.restoreAllMocks()

    const purgeSpies = spyAll('purgeTenantData')
    const second = await del(tid, r, 'c6-d2')
    expect(second.failedSystems).toEqual([])
    expect(second.completed).toBe(true)
    expect(purgeSpies.find(([k]) => k === residual)?.[1].mock.calls.map((c) => c[0])).toEqual([tid])
    expect(await presence(tid)).toEqual(noData())
    expect(await liveMappings(tid)).toEqual([])
    const residualRow = (await gov.listTenantMappings(P, tid)).find((m) => m.externalId === `${residual}-residual-${tid}`)
    const delStep = (await steps(tid, 'DELETE', residual, r))[0]
    expect(residualRow?.status).toBe('DELETED')
    expect(residualRow?.lastRunId).toBe(delStep?.id)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

    for (let i = 0; i < 2; i++) expect((await del(tid, r, `c6-replay-${i}`)).completed).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  // ================================================================ C7 恢复覆盖停用过但没有映射的系统

  it('C7 umami 开户失败没有映射、但停用时成功建了 SUSPEND 步骤：恢复也对 umami 调用外部、记 RESUME SUCCEEDED、列入 updatedSystems，不新建映射；别的租户不受影响', async () => {
    const tid = TEN(20)
    const other = TEN(21)
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
      throw new Error('模拟 umami 开户失败')
    })
    expect((await provision(tid, req(70), 'c7-p')).completed).toBe(false)
    vi.restoreAllMocks()
    expect((await provision(other, req(71), 'c7-po')).completed).toBe(true)
    expect((await suspend(tid, req(72), 'c7-s')).completed).toBe(true)
    expect((await steps(tid, 'SUSPEND', 'umami'))[0]?.status).toBe('SUCCEEDED')
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)

    const provSpies = spyAll('provisionTenant')
    const rs = await resume(tid, req(73), 'c7-r')
    expect(rs.failedSystems).toEqual([])
    expect(rs.completed).toBe(true)
    expect([...rs.updatedSystems].sort()).toEqual(ALL_SYSTEMS)
    expect(provSpies.find(([k]) => k === 'umami')?.[1].mock.calls.map((c) => c[0])).toEqual([tid])
    expect((await steps(tid, 'RESUME', 'umami'))[0]?.status).toBe('SUCCEEDED')
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
    expect(await mappingStatuses(tid)).toEqual(Object.fromEntries(ALL_SYSTEMS.filter((k) => k !== 'umami').map((k) => [k, 'ACTIVE'])))

    // 重放不再调外部
    expect((await resume(tid, req(73), 'c7-r2')).completed).toBe(true)
    expect(callsFor(provSpies, tid)).toBe(ALL_SYSTEMS.length)
    // 跨租户：乙没有被恢复调用，也没有 RESUME 步骤
    expect(callsFor(provSpies, other)).toBe(0)
    expect(await steps(other, 'RESUME')).toEqual([])
  })

  // ================================================================ C8 放弃过期租约的 RUNNING 步骤

  it('C8 umami 退役后残留的过期 RUNNING 开户步骤被放弃：返回 [umami]、步骤 FAILED 且 last_error 含“放弃”和 reason、写一条 j5.step.abandoned；随后原 requestId 重跑开户 completed:true；重复放弃不再生效', async () => {
    const tid = TEN(22)
    const r = req(80)
    await crashProvisionAtUmami(tid, r, 'c8-crash')
    await setComp('umami', 'RETIRED')
    await ageRunning(tid, 'PROVISION', 16)
    expect((await provision(tid, r, 'c8-before')).completed).not.toBe(true)

    const reason = 'umami 已退役，运营确认放弃残留开户'
    const out = await abandon({ tenantId: tid, requestId: r, action: 'PROVISION', reason })
    expect([...out.abandonedSystems]).toEqual(['umami'])
    const row = (await steps(tid, 'PROVISION', 'umami'))[0]
    expect(row?.status).toBe('FAILED')
    expect(row?.last_error ?? '').toContain('放弃')
    expect(row?.last_error ?? '').toContain(reason)
    expect(await auditCount(tid, 'j5.step.abandoned')).toBe(1)

    const again = await abandon({ tenantId: tid, requestId: r, action: 'PROVISION', reason })
    expect([...again.abandonedSystems]).toEqual([])
    expect(await auditCount(tid, 'j5.step.abandoned')).toBe(1)

    const p = await provision(tid, r, 'c8-after')
    expect(p.completed).toBe(true)
  })

  it('C8 只放弃本租户、本请求、本动作且租约已过期的 RUNNING 步骤：租约内、别的租户、别的请求、别的动作一律不动；reason 去空白后为空抛 invalid_input', async () => {
    const tIn = TEN(23)
    const tA = TEN(24)
    const tB = TEN(25)
    await crashProvisionAtUmami(tIn, req(81), 'c8s-in')
    await ageRunning(tIn, 'PROVISION', 5)
    await crashProvisionAtUmami(tA, req(82), 'c8s-a')
    await crashProvisionAtUmami(tB, req(83), 'c8s-b')
    await ageRunning(tA, 'PROVISION', 20)
    await ageRunning(tB, 'PROVISION', 20)
    const snapshot = async (tid: string) => (await steps(tid, 'PROVISION', 'umami')).map((s) => `${s.status}:${s.attempts}`)
    const sIn = await snapshot(tIn)
    const sA = await snapshot(tA)
    const sB = await snapshot(tB)

    for (const bad of ['', '   ', '\n\t ']) {
      await expect(abandon({ tenantId: tA, requestId: req(82), action: 'PROVISION', reason: bad })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect(await snapshot(tA)).toEqual(sA)

    // 不该放弃的情形：返回空列表，或以 AppError 拒绝（都不得改动步骤）
    const expectNoAbandon = async (input: AbandonInput) => {
      const out = await settle(abandon(input))
      if (out.ok) expect({ input, abandoned: [...out.value.abandonedSystems] }).toEqual({ input, abandoned: [] })
      else expect(out.error).toBeInstanceOf(AppError)
    }
    // 租约内：不动
    await expectNoAbandon({ tenantId: tIn, requestId: req(81), action: 'PROVISION', reason: '租约内不应放弃' })
    expect(await snapshot(tIn)).toEqual(sIn)
    // 别的租户的 requestId（跨租户）：不动
    await expectNoAbandon({ tenantId: tA, requestId: req(83), action: 'PROVISION', reason: '跨租户不应放弃' })
    // 别的请求：不动
    await expectNoAbandon({ tenantId: tA, requestId: req(84), action: 'PROVISION', reason: '别的请求不应放弃' })
    // 别的动作：不动
    await expectNoAbandon({ tenantId: tA, requestId: req(82), action: 'RESUME', reason: '别的动作不应放弃' })
    expect(await snapshot(tA)).toEqual(sA)
    expect(await snapshot(tB)).toEqual(sB)
    expect(await auditCount(tA, 'j5.step.abandoned')).toBe(0)
    expect(await auditCount(tIn, 'j5.step.abandoned')).toBe(0)

    // 本租户本请求：放弃；乙不受影响
    expect([...(await abandon({ tenantId: tA, requestId: req(82), action: 'PROVISION', reason: '运营收尾' })).abandonedSystems]).toEqual(['umami'])
    expect((await steps(tA, 'PROVISION', 'umami'))[0]?.status).toBe('FAILED')
    expect(await snapshot(tB)).toEqual(sB)
    expect(await auditCount(tB, 'j5.step.abandoned')).toBe(0)
  })

  // ================================================================ C9 外部调用超时短于租约

  it('C9 externalCallTimeoutMs 必须是正数且小于 15 分钟租约，否则构造时抛 invalid_input；不传用默认值', () => {
    const construct = (v: number | undefined) => {
      try {
        makeGov({ db: t.db, suite, externalCallTimeoutMs: v })
        return null
      } catch (err) {
        return err
      }
    }
    for (const bad of [0, -1, 15 * 60 * 1000, 20 * 60 * 1000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect({ v: bad, err: construct(bad) }).toMatchObject({ v: bad, err: { code: 'invalid_input' } })
    }
    for (const good of [undefined, 1, 1000, 14 * 60 * 1000]) {
      expect({ v: good, err: construct(good) }).toEqual({ v: good, err: null })
    }
  })

  it('C9 开户时 umami 外部调用挂起：超时后 umami 步骤 FAILED 且 last_error 含“超时”，其余 8 个系统照常成功，completed:false', async () => {
    const tid = TEN(26)
    const g = makeGov({ db: t.db, suite, externalCallTimeoutMs: 300 })
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(() => new Promise<{ externalOrgId: string }>(() => {}))
    const started = Date.now()
    const p = await provision(tid, req(90), 'c9-p', g)
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(p.completed).toBe(false)
    expect(p.steps.find((s) => s.system === 'umami')?.status).toBe('FAILED')
    const rows = await steps(tid, 'PROVISION')
    expect(rows.map((s) => `${s.system}:${s.status}`)).toEqual(ALL_SYSTEMS.map((k) => `${k}:${k === 'umami' ? 'FAILED' : 'SUCCEEDED'}`))
    expect(rows.find((s) => s.system === 'umami')?.last_error ?? '').toContain('超时')
  }, 20_000)

  it('C9 删除时 umami 清理挂起、logto 复核挂起：两者 FAILED 且 last_error 含“超时”、进 failedSystems，其余照常清理；停用时 umami 挂起同样超时失败', async () => {
    const tid = TEN(27)
    const g = makeGov({ db: t.db, suite, externalCallTimeoutMs: 300 })
    expect((await provision(tid, req(91), 'c9d-p', g)).completed).toBe(true)

    vi.spyOn(suite.analytics, 'suspendTenant').mockImplementationOnce(() => new Promise<void>(() => {}))
    const s = await suspend(tid, req(92), 'c9d-s', g)
    expect(s.completed).toBe(false)
    expect(s.failedSystems).toEqual(['umami'])
    expect((await steps(tid, 'SUSPEND', 'umami'))[0]?.last_error ?? '').toContain('超时')
    vi.restoreAllMocks()

    vi.spyOn(suite.analytics, 'purgeTenantData').mockImplementationOnce(() => new Promise<{ deletedCount: number; proofId: string }>(() => {}))
    vi.spyOn(suite.auth, 'hasAnyTenantData').mockImplementationOnce(() => new Promise<boolean>(() => {}))
    const started = Date.now()
    const d = await del(tid, req(93), 'c9d-d', g)
    expect(Date.now() - started).toBeLessThan(10_000)
    vi.restoreAllMocks()
    expect(d.completed).toBe(false)
    expect([...d.failedSystems].sort()).toEqual(['logto', 'umami'])
    for (const sys of ['logto', 'umami']) {
      const row = (await steps(tid, 'DELETE', sys))[0]
      expect({ sys, status: row?.status, timeout: (row?.last_error ?? '').includes('超时') }).toEqual({ sys, status: 'FAILED', timeout: true })
    }
    const pres = await presence(tid)
    for (const k of ALL_SYSTEMS) if (k !== 'umami' && k !== 'logto') expect({ k, has: pres[k] }).toEqual({ k, has: false })
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
  }, 20_000)
})
