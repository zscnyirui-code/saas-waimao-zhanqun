// 由非实现方编写的锁定验收测试（FIX-M-J5-F）。实现者不得修改本文件（J2-03，指纹锁定在 .eng/test-locks/locks-fix-m-j5-f-tests.json）。
// 依据：docs/engineering/reviews/FIX-M-J5-cross-review.md 的 N1、N2、N3、N5，与 M-J5 模块规格（J5-04 停用/恢复、J5-05 删除复核）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变，错误码沿用 AppError）：
// - N1：租户已停用（映射为 SUSPENDED，或最近一次成功的生命周期动作是 SUSPEND）时，用新 requestId 开户必须抛 'invalid_state'，
//   不调用任何系统的 provisionTenant，不留本请求的 PROVISION 步骤；外部保持停用（auth.createSession 仍为 forbidden）。
//   显式 RESUME 之后才可恢复与再开户。只作用于本租户：别的租户开户不受影响。
// - N2：停用与进行中的开户/恢复互斥。某系统的外部调用尚未返回时发起停用：要么停用抛 'invalid_state' 且不调任何 suspendTenant，
//   要么（等待后）停用把 9 个系统全部停住。不允许“停用报告 completed:true，而某系统映射 ACTIVE、外部仍可用”。
// - N3：同一 requestId 重放已完成的删除时，必须再次调用适配器 hasAnyTenantData 复核外部；外部又冒出数据时不得返回 completed:true
//   （补删干净后可以报完成）。只清本租户，别的租户的数据不动。外部干净时重放仍返回完成，且删除审计只记一次。
// - N5：已删除的租户执行 SUSPEND 抛 'invalid_state'，不调 suspendTenant，不留 SUSPEND 步骤。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `f5${String(n).padStart(6, '0')}-0000-4000-8000-0000000000f5`
const STAFF = 'e8f50000-2222-4000-8000-000000000009'
const req = (n: number) => `a8f50000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-F 独立验收核验' }
const USER = 'u-fix-m-j5-f'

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
const DB_TIMEOUT = 120_000

type Outcome<T> = { ok: true; value: T } | { ok: false; code: unknown; message: string }
const settle = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (e: unknown) => ({ ok: false as const, code: (e as { code?: unknown }).code, message: String((e as Error)?.message) }),
  )

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

describe('FIX-M-J5-F：停用不可被开户绕过、停用与开户/恢复互斥、删除重放复核外部（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const allPresence = (v: boolean) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, v]))
  const mappingStatuses = async (tenantId: string) =>
    Object.fromEntries((await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED').map((m) => [m.system, m.status]))
  const allMapped = (status: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, status]))
  const stepRows = async (tenantId: string, action: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ system: string; status: string }>(
          `SELECT system, status FROM provision_run WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR request_id::text = $3) ORDER BY system`,
          [tenantId, action, requestId ?? null],
        ),
      )
    ).rows
  const auditCount = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
      )
    ).rows[0]?.c ?? -1

  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const suspend = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.suspend', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '风控停用' })
  const resume = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.resume', runId }, { tenantId, requestId, action: 'RESUME' })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })

  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData' | 'hasAnyTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)

  const sessionOutcome = async (tenantId: string) => settle(suite.auth.createSession({ tenantId, userId: USER, ttlSec: 60 }))

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 20 }, (_, i) => `('${TEN(i + 1)}','fixj5f-${i + 1}','FixJ5 F ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5f-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  }, DB_TIMEOUT)
  afterAll(async () => {
    await t?.close()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ---------------- N1 ----------------
  it(
    'N1-a) 开户 → 停用后，用新 requestId 开户抛 invalid_state，不调任何 provisionTenant、不留该请求的步骤；外部仍停用，映射仍全 SUSPENDED',
    async () => {
      const tid = TEN(1)
      expect((await provision(tid, req(1), 'n1a-prov')).completed).toBe(true)
      expect((await suspend(tid, req(2), 'n1a-susp')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const provSpies = spyAll('provisionTenant')
      const r = await settle(provision(tid, req(3), 'n1a-prov2'))
      expect(r).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(totalCalls(provSpies)).toBe(0)
      vi.restoreAllMocks()

      expect(await stepRows(tid, 'PROVISION', req(3))).toEqual([])
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))

      // 再换一个新号重试也一样（不是只挡一次）
      const r2 = await settle(provision(tid, req(4), 'n1a-prov3'))
      expect(r2).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
    },
    DB_TIMEOUT,
  )

  it(
    'N1-b) 重放停用前已完成的开户请求，不得解除外部停用（不调 provisionTenant，或直接 invalid_state）',
    async () => {
      const tid = TEN(2)
      expect((await provision(tid, req(10), 'n1b-prov')).completed).toBe(true)
      expect((await suspend(tid, req(11), 'n1b-susp')).completed).toBe(true)

      const provSpies = spyAll('provisionTenant')
      const r = await settle(provision(tid, req(10), 'n1b-replay'))
      if (!r.ok) expect(r.code).toBe('invalid_state')
      expect(totalCalls(provSpies)).toBe(0)
      vi.restoreAllMocks()

      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
    },
    DB_TIMEOUT,
  )

  it(
    'N1-c) 从未开户就被停用的租户（最近一次成功动作为 SUSPEND），新号开户也抛 invalid_state、不调 provisionTenant',
    async () => {
      const tid = TEN(3)
      expect((await suspend(tid, req(20), 'n1c-susp')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const provSpies = spyAll('provisionTenant')
      const r = await settle(provision(tid, req(21), 'n1c-prov'))
      expect(r).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(totalCalls(provSpies)).toBe(0)
      vi.restoreAllMocks()
      expect(await stepRows(tid, 'PROVISION')).toEqual([])
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
    },
    DB_TIMEOUT,
  )

  it(
    'N1-d) 显式 RESUME 后恢复可用，之后新号开户 completed:true；甲停用期间乙租户开户不受影响（跨租户）',
    async () => {
      const a = TEN(4)
      const b = TEN(5)
      expect((await provision(a, req(30), 'n1d-prov-a')).completed).toBe(true)
      expect((await suspend(a, req(31), 'n1d-susp-a')).completed).toBe(true)

      // 甲停用期间，乙正常开户
      expect((await provision(b, req(32), 'n1d-prov-b')).completed).toBe(true)
      expect(await mappingStatuses(b)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(b)).toMatchObject({ ok: true })
      // 乙开户不会顺带解除甲的停用
      expect(await sessionOutcome(a)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await mappingStatuses(a)).toEqual(allMapped('SUSPENDED'))

      const r = await resume(a, req(33), 'n1d-resume-a')
      expect(r.completed).toBe(true)
      expect(await mappingStatuses(a)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(a)).toMatchObject({ ok: true })

      const p = await provision(a, req(34), 'n1d-prov-a2')
      expect(p.completed).toBe(true)
      expect(await mappingStatuses(a)).toEqual(allMapped('ACTIVE'))
    },
    DB_TIMEOUT,
  )

  // ---------------- N2 ----------------
  // 在 logto 的外部调用里挂起，直到停用请求结束（或最多 3 秒，以便“等待式”实现能推进），再真正调用原方法
  const holdLogto = (methods: readonly string[]) => {
    const entered = deferred()
    const release = deferred()
    const auth = suite.auth as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    for (const m of methods) {
      if (typeof auth[m] !== 'function') continue
      const orig = auth[m].bind(suite.auth)
      vi.spyOn(auth, m as never).mockImplementationOnce((async (...args: unknown[]) => {
        entered.resolve()
        await release.promise
        return orig(...args)
      }) as never)
    }
    return { entered, release }
  }

  const raceSuspendAgainst = async (tid: string, inflight: Promise<unknown>, hold: ReturnType<typeof holdLogto>, suspendReq: string, tag: string) => {
    const inflightOutcome = settle(inflight)
    const first = await Promise.race([hold.entered.promise.then(() => 'entered' as const), inflightOutcome.then(() => 'finished' as const)])
    expect(first, '进行中的请求没有调用 logto 外部方法，无法构造交错').toBe('entered')

    const suspSpies = spyAll('suspendTenant')
    const suspOutcome = settle(suspend(tid, suspendReq, `${tag}-susp`))
    await Promise.race([suspOutcome, sleep(3000)])
    const suspendCallsBeforeRelease = totalCalls(suspSpies)
    hold.release.resolve()
    const s = await suspOutcome
    const i = await inflightOutcome
    const suspendCalls = totalCalls(suspSpies)
    vi.restoreAllMocks()
    return { s, i, suspendCalls, suspendCallsBeforeRelease }
  }

  const assertConsistentAfterRace = async (
    tid: string,
    r: { s: Outcome<{ completed: boolean; updatedSystems: readonly string[]; failedSystems: readonly string[] }>; suspendCalls: number },
  ) => {
    const statuses = await mappingStatuses(tid)
    if (r.s.ok && r.s.value.completed) {
      // 停用报告完成：9 个系统都必须停住，没有任何 ACTIVE 映射，外部认证不可用
      expect([...r.s.value.updatedSystems].sort()).toEqual([...ALL_SYSTEMS].sort())
      expect(Object.values(statuses).filter((s) => s === 'ACTIVE')).toEqual([])
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
    } else {
      // 停用被拒：必须是明确的 invalid_state，且没有对外部做任何停用（避免半停半开）
      expect(r.s).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(r.suspendCalls).toBe(0)
      expect(Object.values(statuses).filter((s) => s === 'SUSPENDED')).toEqual([])
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
    }
    return statuses
  }

  it(
    'N2-a) logto 开户外部调用未返回时发起停用：要么停用 invalid_state 且不动外部，要么 9 个系统全停；不得出现停用完成而 logto ACTIVE、外部可用',
    async () => {
      const tid = TEN(6)
      const hold = holdLogto(['provisionTenant'])
      const r = await raceSuspendAgainst(tid, provision(tid, req(40), 'n2a-prov'), hold, req(41), 'n2a')
      await assertConsistentAfterRace(tid, r)

      if (!(r.s.ok && r.s.value.completed)) {
        // 停用被拒的一侧：开户照常完成，之后用新号停用能把 9 个系统全部停住（不会被永久卡住）
        expect(r.i).toMatchObject({ ok: true, value: { completed: true } })
        expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
        const again = await suspend(tid, req(42), 'n2a-susp2')
        expect(again.completed).toBe(true)
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      }
    },
    DB_TIMEOUT,
  )

  it(
    'N2-b) 恢复（RESUME）在 logto 外部调用未返回时发起停用：同样必须互斥，最终不得出现停用完成而 logto ACTIVE、外部可用',
    async () => {
      const tid = TEN(7)
      expect((await provision(tid, req(50), 'n2b-prov')).completed).toBe(true)
      expect((await suspend(tid, req(51), 'n2b-susp0')).completed).toBe(true)

      const hold = holdLogto(['provisionTenant', 'resumeTenant'])
      const r = await raceSuspendAgainst(tid, resume(tid, req(52), 'n2b-resume'), hold, req(53), 'n2b')
      await assertConsistentAfterRace(tid, r)
      if (!(r.s.ok && r.s.value.completed)) {
        expect(r.i).toMatchObject({ ok: true, value: { completed: true } })
        expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
      }
    },
    DB_TIMEOUT,
  )

  it(
    'N2-c) 互斥只按本租户：乙租户开户挂起时，甲租户停用照常完成',
    async () => {
      const a = TEN(8)
      const b = TEN(9)
      expect((await provision(a, req(60), 'n2c-prov-a')).completed).toBe(true)

      const hold = holdLogto(['provisionTenant'])
      const inflight = settle(provision(b, req(61), 'n2c-prov-b'))
      await hold.entered.promise
      const s = await settle(suspend(a, req(62), 'n2c-susp-a'))
      hold.release.resolve()
      expect(await inflight).toMatchObject({ ok: true, value: { completed: true } })
      vi.restoreAllMocks()

      expect(s).toMatchObject({ ok: true, value: { completed: true } })
      expect(await mappingStatuses(a)).toEqual(allMapped('SUSPENDED'))
      expect(await mappingStatuses(b)).toEqual(allMapped('ACTIVE'))
    },
    DB_TIMEOUT,
  )

  // ---------------- N3 ----------------
  it(
    'N3-a) 同号重放已完成的删除必须再次 hasAnyTenantData 复核；外部又冒出数据时不得报 completed:true（补删干净才可报完成），且不动别的租户',
    async () => {
      const tid = TEN(10)
      const other = TEN(11)
      expect((await provision(tid, req(70), 'n3a-prov')).completed).toBe(true)
      expect((await provision(other, req(71), 'n3a-prov-other')).completed).toBe(true)
      expect((await del(tid, req(72), 'n3a-del')).completed).toBe(true)
      expect(await presence(tid)).toEqual(allPresence(false))

      // 模拟僵尸调用落地：删除完成后 umami 外部又建出该租户的对象
      await suite.analytics.provisionTenant(tid, 'zombie-after-delete')
      expect(await suite.analytics.hasAnyTenantData(tid)).toBe(true)

      const checkSpies = spyAll('hasAnyTenantData')
      const replay = await del(tid, req(72), 'n3a-del-replay')
      const umamiChecks = checkSpies.find(([k]) => k === 'umami')?.[1].mock.calls.filter((c) => c[0] === tid).length ?? 0
      vi.restoreAllMocks()

      expect(umamiChecks).toBeGreaterThanOrEqual(1)
      const after = await presence(tid)
      if (replay.completed) {
        expect(after).toEqual(allPresence(false))
      } else {
        expect(replay.failedSystems).toContain('umami')
      }
      // 不变量：报告完成 ⇒ 外部全无数据
      expect(replay.completed && after.umami).toBe(false)

      // 跨租户：乙的外部数据与映射原样
      expect(await presence(other)).toEqual(allPresence(true))
      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      // 墓碑仍在：删除后不得再开户
      expect(await settle(provision(tid, req(73), 'n3a-prov-after'))).toMatchObject({ ok: false, code: 'invalid_state' })
    },
    DB_TIMEOUT,
  )

  it(
    'N3-b) 回归：外部干净时同号重放删除（多次）仍 completed:true，删除审计只记一次',
    async () => {
      const tid = TEN(12)
      expect((await provision(tid, req(80), 'n3b-prov')).completed).toBe(true)
      expect((await del(tid, req(81), 'n3b-del')).completed).toBe(true)
      for (let i = 0; i < 3; i++) {
        const replay = await del(tid, req(81), `n3b-replay-${i}`)
        expect(replay.completed).toBe(true)
        expect(replay.failedSystems).toEqual([])
      }
      expect(await presence(tid)).toEqual(allPresence(false))
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
    },
    DB_TIMEOUT,
  )

  // ---------------- N5 ----------------
  it(
    'N5) 已删除的租户执行 SUSPEND 抛 invalid_state，不调 suspendTenant，不留 SUSPEND 步骤与停用审计',
    async () => {
      const tid = TEN(13)
      expect((await provision(tid, req(90), 'n5-prov')).completed).toBe(true)
      expect((await del(tid, req(91), 'n5-del')).completed).toBe(true)

      const suspSpies = spyAll('suspendTenant')
      const r = await settle(suspend(tid, req(92), 'n5-susp'))
      expect(r).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(totalCalls(suspSpies)).toBe(0)
      vi.restoreAllMocks()
      expect(await stepRows(tid, 'SUSPEND')).toEqual([])
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(0)
    },
    DB_TIMEOUT,
  )

  // ---------------- 回归 ----------------
  it(
    '回归) 开户 → 停用（同号重放 3 次只生效一次）→ RESUME → 可用；停用审计只记一次',
    async () => {
      const tid = TEN(14)
      expect((await provision(tid, req(100), 'rg-prov')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })

      for (let i = 0; i < 3; i++) {
        const s = await suspend(tid, req(101), `rg-susp-${i}`)
        expect(s.completed).toBe(true)
        expect(s.failedSystems).toEqual([])
      }
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)
      expect((await stepRows(tid, 'SUSPEND')).length).toBe(ALL_SYSTEMS.length)

      const r = await resume(tid, req(102), 'rg-resume')
      expect(r.completed).toBe(true)
      expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
      expect(await presence(tid)).toEqual(allPresence(true))
    },
    DB_TIMEOUT,
  )
})
