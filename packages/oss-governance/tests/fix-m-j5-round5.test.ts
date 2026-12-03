// FIX-M-J5 第五轮独立验收测试（非实现方编写，J2-03）：对应第四轮修复后安全复核的 L1。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 复核发现：开户在 umami 停在 RUNNING 后崩溃，started_at 已超 15 分钟租约；同一 requestId 重跑开户时，
// beginStep 对 RUNNING 只做 SET status='RUNNING'，状态未变，触发器不刷新 started_at / attempts，租约仍是过期的。
// 于是在 umami 的外部 provisionTenant 返回前跑完整删除，删除报告 completed:true，随后外部数据落地，残留。
//
// 对实现者的接口约定（签名不变）：
// - 重跑遇到已过租约的 RUNNING 步骤，必须续租：started_at 刷新为数据库 now()、attempts 加一
//   （可先置 FAILED 写“租约过期”，再 FAILED→RUNNING）。续租后该步骤重新算“进行中”，挡住删除。
//   a) 上述交错下删除抛 'invalid_state'，不调任何 purgeTenantData，不留 DELETE 步骤；开户重跑 completed:true，umami 映射 ACTIVE。
//   b) 重跑时（在 umami provisionTenant 的 mock 里查询）该步骤 started_at 距 now() 不超过 1 分钟，attempts 比崩溃后大 1。
//      只作用于本租户：另一个租户同样过期的 RUNNING 步骤不被续租。
//   c) 不变量：只要删除报告 completed:true，9 个系统 hasAnyTenantData 全 false（在开户重跑落地之后检查）。
// 模拟崩溃：umami 外部 provisionTenant 抛错（未建出对象）后，记失败的事务开始前进程“死掉”，步骤停在 RUNNING；
// 超租约用表属主临时关触发器把 started_at / updated_at 改到 20 分钟前（0145 触发器不允许应用改 started_at）。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `d5${String(n).padStart(6, '0')}-0000-4000-8000-0000000000d5`
const STAFF = 'e8a00000-2222-4000-8000-000000000009'
const req = (n: number) => `a8a00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5 第五轮独立验收核验' }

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

describe('FIX-M-J5 第五轮：重跑遇到过期租约的 RUNNING 步骤必须续租，删除不得与进行中的外部开户交错（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const mappingStatuses = async (tenantId: string) =>
    Object.fromEntries((await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED').map((m) => [m.system, m.status]))
  const stepRows = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ system: string; status: string }>(`SELECT system, status FROM provision_run WHERE tenant_id = $1 AND action = $2 ORDER BY system`, [
          tenantId,
          action,
        ]),
      )
    ).rows
  const umamiStep = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ status: string; attempts: number; age_s: number }>(
          `SELECT status, attempts, extract(epoch FROM (now() - started_at))::float8 AS age_s
             FROM provision_run WHERE tenant_id = $1 AND action = 'PROVISION' AND system = 'umami'`,
          [tenantId],
        ),
      )
    ).rows
  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const spyPurge = () => SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), 'purgeTenantData')] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)

  // 模拟开户崩溃：umami 外部调用抛错（未建出对象），记失败的事务前进程死掉 → umami 停在 RUNNING，外部无数据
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
    await expect(crashingGov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })).rejects.toThrow('模拟开户进程崩溃')
    vi.restoreAllMocks()
    expect((await stepRows(tenantId, 'PROVISION')).filter((r) => r.status !== 'SUCCEEDED')).toEqual([{ system: 'umami', status: 'RUNNING' }])
    expect(await suite.analytics.hasAnyTenantData(tenantId)).toBe(false)
  }

  const ageRunningProvision = async (tenantId: string, minutesAgo: number) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes', updated_at = now() - interval '${minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = 'PROVISION' AND status = 'RUNNING';
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
    const rows = await umamiStep(tenantId)
    expect(rows.length).toBe(1)
    expect(rows[0]?.status).toBe('RUNNING')
    expect(rows[0]?.age_s).toBeGreaterThan((minutesAgo - 1) * 60)
  }

  // 交错：同号重跑开户，在 umami 外部 provisionTenant 返回前跑完整删除；返回删除结果（或错误码）与 mock 内观察到的步骤行
  const interleave = async (tenantId: string, provReq: string, delReq: string, tag: string) => {
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    let delOutcome: { ok: true; completed: boolean } | { ok: false; code: unknown; message: string } | undefined
    let seen: { status: string; attempts: number; age_s: number }[] = []
    let purgeCallsDuringDelete = -1
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      seen = await umamiStep(tenantId)
      const purgeSpies = spyPurge()
      try {
        const d = await del(tenantId, delReq, `${tag}-del`)
        delOutcome = { ok: true, completed: d.completed }
      } catch (e) {
        delOutcome = { ok: false, code: (e as { code?: unknown }).code, message: String((e as Error).message) }
      }
      purgeCallsDuringDelete = totalCalls(purgeSpies)
      for (const [, s] of purgeSpies) s.mockRestore()
      return orig(a, k)
    })
    // 开户重跑本身可能因墓碑抛错；不在这里吞掉判断，交给各用例断言（外部数据此时已落地）
    const prov = await provision(tenantId, provReq, `${tag}-prov`).then(
      (v) => ({ ok: true as const, completed: v.completed }),
      (e: unknown) => ({ ok: false as const, code: (e as { code?: unknown }).code }),
    )
    vi.restoreAllMocks()
    return { prov, delOutcome, seen, purgeCallsDuringDelete }
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 10 }, (_, i) => `('${TEN(i + 1)}','fixj5r5-${i + 1}','FixJ5 R5 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5r5-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => {
    await t.close()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a) 过期 RUNNING 步骤被同号重跑时，删除在外部开户进行中抛 invalid_state、不调 purge、不留 DELETE 步骤；重跑开户 completed:true 且 umami 映射 ACTIVE', async () => {
    const tid = TEN(1)
    await crashProvisionAtUmami(tid, req(1), 'a-crash')
    await ageRunningProvision(tid, 20)

    const r = await interleave(tid, req(1), req(2), 'a')
    expect(r.delOutcome).toMatchObject({ ok: false, code: 'invalid_state' })
    expect(r.purgeCallsDuringDelete).toBe(0)
    expect(await stepRows(tid, 'DELETE')).toEqual([])

    expect(r.prov).toEqual({ ok: true, completed: true })
    expect(await mappingStatuses(tid)).toMatchObject({ umami: 'ACTIVE' })
    expect(Object.values(await mappingStatuses(tid))).toEqual(ALL_SYSTEMS.map(() => 'ACTIVE'))
    expect((await stepRows(tid, 'PROVISION')).every((x) => x.status === 'SUCCEEDED')).toBe(true)

    // 之后正常删除可完成，且外部数据全清（续租不会把租户永久卡住）
    const d = await del(tid, req(3), 'a-del-after')
    expect(d.completed).toBe(true)
    expect(await presence(tid)).toEqual(noData())
  })

  it('b) 重跑续租：provisionTenant 执行时 umami 步骤 started_at 距 now() 不超过 1 分钟、attempts 比崩溃后大 1；别的租户的过期步骤不被续租', async () => {
    const tid = TEN(2)
    const other = TEN(3)
    await crashProvisionAtUmami(tid, req(10), 'b-crash')
    await crashProvisionAtUmami(other, req(11), 'b-crash-other')
    await ageRunningProvision(tid, 20)
    await ageRunningProvision(other, 20)
    const before = (await umamiStep(tid))[0]
    const otherBefore = (await umamiStep(other))[0]
    expect(before).toBeDefined()

    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    let seen: { status: string; attempts: number; age_s: number }[] = []
    let seenOther: { status: string; attempts: number; age_s: number }[] = []
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      seen = await umamiStep(tid)
      seenOther = await umamiStep(other)
      return orig(a, k)
    })
    const p = await provision(tid, req(10), 'b-prov')
    vi.restoreAllMocks()

    expect(seen.length).toBe(1)
    expect(seen[0]?.status).toBe('RUNNING')
    expect(seen[0]?.age_s).toBeLessThanOrEqual(60)
    expect(seen[0]?.age_s).toBeGreaterThanOrEqual(-1)
    expect(seen[0]?.attempts).toBe((before?.attempts ?? 0) + 1)
    expect(p.completed).toBe(true)

    // 跨租户：乙的过期 RUNNING 步骤原样未动（仍过期、attempts 不变）
    expect(seenOther[0]?.status).toBe('RUNNING')
    expect(seenOther[0]?.attempts).toBe(otherBefore?.attempts)
    expect(seenOther[0]?.age_s).toBeGreaterThan(19 * 60)
    // 乙作为真正的过期残留，删除仍可推进并清空
    const d = await del(other, req(12), 'b-del-other')
    expect(d.completed).toBe(true)
    expect(await presence(other)).toEqual(noData())
  })

  it('c) 不变量：交错下删除若报告 completed:true，则开户重跑落地后 9 个系统 hasAnyTenantData 全 false（重复 3 个租户）', async () => {
    for (const [i, n] of [4, 5, 6].entries()) {
      const tid = TEN(n)
      await crashProvisionAtUmami(tid, req(20 + i * 3), `c-crash-${i}`)
      await ageRunningProvision(tid, 20)
      const r = await interleave(tid, req(20 + i * 3), req(21 + i * 3), `c-${i}`)
      expect(r.delOutcome).toBeDefined()
      if (r.delOutcome?.ok && r.delOutcome.completed) {
        expect({ tid, presence: await presence(tid) }).toEqual({ tid, presence: noData() })
      } else {
        // 被挡下时必须是明确的 invalid_state，而不是别的错误
        expect(r.delOutcome).toMatchObject({ ok: false, code: 'invalid_state' })
      }
    }
  })
})
