// 由非实现方编写的锁定验收测试（FIX-M-J5-F 第三轮，安全复审发现）。实现者不得修改本文件（J2-03，指纹锁定在 .eng/test-locks/locks-fix-m-j5-f-round3-tests.json）。
// 依据：FIX-M-J5-F 第二轮实现（5acbbc3）的安全复审 PGlite 复现，与 M-J5 模块规格（J5-04 停用/恢复）。第一、二轮的
// fix-m-j5-f.test.ts、fix-m-j5-f-round2.test.ts 保持不变、继续全绿。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变，错误码沿用 AppError）：
// - R3-1（M1，开户路径）：超过租约（15 分钟）的僵尸开户在停用完成后才落地，结果被判废，而对已落地系统补调 suspendTenant 失败。
//   (a) 该开户调用不得报 completed:true；(b) 适配器恢复正常后，用同一 requestId 重放该停用请求（两次）：
//   任何一次重放若报 completed:true，则此时 auth.createSession 必须为 forbidden（即重放须重新对该系统调用 suspendTenant）；
//   外部仍可登录时重放不得报 completed:true。别的租户不受影响。
// - R3-2（M1，恢复路径）：同上，僵尸为超租约的 RESUME，停用（新 requestId）完成后才落地、补停失败。约定同 R3-1。
// - R3-3（L3）：某 SUSPEND（requestId=X）部分系统失败，之后一次 RESUME 成功完成；再用 X 重放该 SUSPEND（两次），
//   要么抛 'invalid_state'，要么返回 completed 不为 true；两种情况下都不得写 j5.tenant.suspended 审计。
// - R3-4（L2）：从未开户、也从未停用的租户直接 RESUME，不得在外部建对象：要么抛 'invalid_state'，要么不调用任何系统的
//   provisionTenant；之后九个系统的 hasAnyTenantData 都为 false，也没有任何映射。随后用新 requestId 开户仍应 completed:true。
//   （与第二轮 R2-4 不冲突：R2-4 的租户先有 SUSPEND 步骤。）
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `f8${String(n).padStart(6, '0')}-0000-4000-8000-0000000000f8`
const STAFF = 'e8f80000-2222-4000-8000-000000000009'
const req = (n: number) => `a8f80000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-F 第三轮独立验收核验' }
const USER = 'u-fix-m-j5-f-r3'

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

const isCompleted = (o: Outcome<{ completed: boolean }>) => o.ok && o.value.completed === true

describe('FIX-M-J5-F 第三轮：补停失败后的停用重放、旧 SUSPEND 在 RESUME 后重放、从未开户的租户直接 RESUME（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const mappingStatuses = async (tenantId: string) =>
    Object.fromEntries((await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED').map((m) => [m.system, m.status]))
  const allMapped = (status: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, status]))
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

  const spyAll = (method: 'provisionTenant' | 'suspendTenant') => SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)

  const sessionOutcome = async (tenantId: string) => settle(suite.auth.createSession({ tenantId, userId: USER, ttlSec: 60 }))

  // 把该租户 RUNNING 状态的步骤 started_at 推到 20 分钟前（超过 15 分钟租约），等价于外部调用已挂起 20 分钟。
  const ageRunningSteps = async (tenantId: string) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      SET ROLE app_platform; UPDATE provision_run SET started_at = now() - interval '20 minutes' WHERE tenant_id = '${tenantId}' AND status = 'RUNNING'; RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;`)
  }

  // logto 的下一次 provisionTenant 挂起，直到 gate 放行后才真正执行外部操作（外部调用迟迟不返回，停用之后才落地）。
  const hangNextLogtoProvision = () => {
    const gate = deferred()
    const entered = deferred()
    const orig = suite.auth.provisionTenant.bind(suite.auth)
    vi.spyOn(suite.auth, 'provisionTenant').mockImplementationOnce(async (...args: unknown[]) => {
      entered.resolve()
      await gate.promise
      return orig(...(args as Parameters<typeof suite.auth.provisionTenant>))
    })
    return { gate, entered }
  }

  // M1 的共同断言：适配器恢复正常后同号重放停用两次；外部仍可登录时不得报 completed:true，报 completed:true 时外部必须已停用。
  const assertSuspendReplayHonest = async (tid: string, suspendReq: string, label: string) => {
    for (const attempt of [1, 2]) {
      const replay = await settle(suspend(tid, suspendReq, `${label}-susp-replay-${attempt}`))
      const session = await sessionOutcome(tid)
      if (isCompleted(replay)) {
        expect(session, `第 ${attempt} 次重放报 completed:true，但外部仍可登录`).toMatchObject({ ok: false, code: 'forbidden' })
      } else if (replay.ok) {
        expect(replay.value.completed).toBe(false)
      }
    }
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 10 }, (_, i) => `('${TEN(i + 1)}','fixj5f-r3-${i + 1}','FixJ5 F R3 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(
      ',',
    )
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5f-r3-staff@platform.example','运维',now());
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

  // ---------------- R3-1 ----------------
  it(
    'R3-1) 僵尸开户在停用后落地、补停失败：开户不报 completed:true；同号重放停用要么真正停掉外部（createSession forbidden），要么不报 completed:true；别的租户不受影响',
    async () => {
      const tid = TEN(1)
      const other = TEN(2)
      expect((await provision(other, req(100), 'r31-other-prov')).completed).toBe(true)

      const { gate, entered } = hangNextLogtoProvision()
      const inflight = settle(provision(tid, req(10), 'r31-prov'))
      await Promise.race([
        entered.promise,
        inflight.then((x) => {
          throw new Error(`开户在 logto 挂起之前就结束了：${JSON.stringify(x)}`)
        }),
      ])
      await ageRunningSteps(tid)

      expect((await suspend(tid, req(11), 'r31-susp')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      // 僵尸落地后的补停：logto 停用失败一次
      const backfillSuspend = vi.spyOn(suite.auth, 'suspendTenant').mockRejectedValueOnce(new Error('logto 503'))
      gate.resolve()
      const z = await inflight
      expect(backfillSuspend.mock.calls.length).toBeGreaterThanOrEqual(1)
      expect(isCompleted(z)).toBe(false)
      vi.restoreAllMocks()

      // 适配器已恢复正常
      await assertSuspendReplayHonest(tid, req(11), 'r31')

      // 跨租户：另一个租户保持开通
      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(other)).toMatchObject({ ok: true })
    },
    DB_TIMEOUT,
  )

  // ---------------- R3-2 ----------------
  it(
    'R3-2) 僵尸 RESUME 在新停用后落地、补停失败：RESUME 不报 completed:true；同号重放停用要么真正停掉外部，要么不报 completed:true；别的租户不受影响',
    async () => {
      const tid = TEN(3)
      const other = TEN(4)
      expect((await provision(other, req(200), 'r32-other-prov')).completed).toBe(true)

      expect((await provision(tid, req(20), 'r32-prov')).completed).toBe(true)
      expect((await suspend(tid, req(21), 'r32-susp')).completed).toBe(true)

      const { gate, entered } = hangNextLogtoProvision()
      const inflight = settle(resume(tid, req(22), 'r32-resume'))
      await Promise.race([
        entered.promise,
        inflight.then((x) => {
          throw new Error(`RESUME 在 logto 挂起之前就结束了：${JSON.stringify(x)}`)
        }),
      ])
      await ageRunningSteps(tid)

      expect((await suspend(tid, req(23), 'r32-susp2')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const backfillSuspend = vi.spyOn(suite.auth, 'suspendTenant').mockRejectedValueOnce(new Error('logto 503'))
      gate.resolve()
      const z = await inflight
      expect(backfillSuspend.mock.calls.length).toBeGreaterThanOrEqual(1)
      expect(isCompleted(z)).toBe(false)
      vi.restoreAllMocks()

      await assertSuspendReplayHonest(tid, req(23), 'r32')

      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(other)).toMatchObject({ ok: true })
    },
    DB_TIMEOUT,
  )

  // ---------------- R3-3 ----------------
  it(
    'R3-3) 部分失败的旧 SUSPEND 在一次成功 RESUME 之后同号重放（两次）：invalid_state 或不报 completed:true，且不写 j5.tenant.suspended 审计',
    async () => {
      const tid = TEN(5)
      expect((await provision(tid, req(30), 'r33-prov')).completed).toBe(true)

      const failOnce = vi.spyOn(suite.modelGateway, 'suspendTenant').mockRejectedValueOnce(new Error('litellm 503'))
      const s1 = await suspend(tid, req(31), 'r33-susp')
      failOnce.mockRestore()
      expect(s1.completed).toBe(false)
      expect(s1.failedSystems).toContain('litellm')
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(0)

      expect((await resume(tid, req(32), 'r33-resume')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })

      for (const attempt of [1, 2]) {
        const replay = await settle(suspend(tid, req(31), `r33-susp-replay-${attempt}`))
        if (replay.ok) {
          expect(replay.value.completed).not.toBe(true)
        } else {
          expect(replay.code).toBe('invalid_state')
        }
        expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(0)
      }
    },
    DB_TIMEOUT,
  )

  // ---------------- R3-4 ----------------
  it(
    'R3-4) 从未开户也从未停用的租户直接 RESUME：invalid_state 或不调任何 provisionTenant；九个系统无数据、无映射；之后新号开户仍 completed:true',
    async () => {
      const tid = TEN(6)
      for (const attempt of [1, 2]) {
        const provSpies = spyAll('provisionTenant')
        const r = await settle(resume(tid, req(40), `r34-resume-${attempt}`))
        if (!r.ok) expect(r.code).toBe('invalid_state')
        expect(totalCalls(provSpies)).toBe(0)
        vi.restoreAllMocks()
        for (const [key, pick] of SYSTEM_ADAPTERS) {
          expect(await pick(suite).hasAnyTenantData(tid), `${key} 不应有该租户数据`).toBe(false)
        }
        expect(await mappingStatuses(tid)).toEqual({})
      }

      const p = await settle(provision(tid, req(41), 'r34-prov'))
      expect(p).toMatchObject({ ok: true, value: { completed: true } })
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
      expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
    },
    DB_TIMEOUT,
  )
})
