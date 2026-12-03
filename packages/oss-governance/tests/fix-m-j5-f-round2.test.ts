// 由非实现方编写的锁定验收测试（FIX-M-J5-F 第二轮，安全预审发现）。实现者不得修改本文件（J2-03，指纹锁定在 .eng/test-locks/locks-fix-m-j5-f-round2-tests.json）。
// 依据：FIX-M-J5-F 第一轮实现（e17d7ea）的安全预审 PGlite 复现，与 M-J5 模块规格（J5-04 停用/恢复）。第一轮的 fix-m-j5-f.test.ts 保持不变、继续全绿。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变，错误码沿用 AppError）：
// - R2-1：旧 RESUME 不得撤销较新的 SUSPEND。某 RESUME（requestId=X）部分失败后，又有新的 SUSPEND 成功完成；此后用 X 重放 RESUME，
//   要么抛 'invalid_state'，要么返回 completed 不为 true 且 updatedSystems 为空；两种情况下都不调用任何系统的 provisionTenant，
//   映射保持全 SUSPENDED，auth.createSession 仍为 forbidden。重放多次结果相同。之后用新 requestId 开户也必须抛 'invalid_state'。
// - R2-2：超过租约（15 分钟）的 RUNNING 开户步骤视为僵尸。停用在其后完成（completed:true）时，僵尸开户的挂起调用即便随后返回，
//   开户也不得报 completed:true，不得再对其余系统调用 provisionTenant；最终 auth.createSession 仍为 forbidden（实现可以对已落地的系统
//   补调 suspendTenant），映射里没有 ACTIVE。之后新 requestId 开户抛 'invalid_state'。别的租户不受影响（不被停用）。
// - R2-3：RESUME 中途失败（仍有映射为 SUSPENDED）后，新 requestId 开户必须抛 'invalid_state'，不调任何 provisionTenant，
//   外部保持停用（logto 映射仍 SUSPENDED，createSession 仍 forbidden）。只能通过 RESUME 继续恢复。
// - R2-4：从未开户就被停用的租户，显式 RESUME 之后必须能恢复：RESUME 之后用新 requestId 开户返回 completed:true，
//   createSession 可用；不允许“RESUME 返回 completed:true，之后开户仍抛 invalid_state”的死局。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `f7${String(n).padStart(6, '0')}-0000-4000-8000-0000000000f7`
const STAFF = 'e8f70000-2222-4000-8000-000000000009'
const req = (n: number) => `a8f70000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-F 第二轮独立验收核验' }
const USER = 'u-fix-m-j5-f-r2'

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

describe('FIX-M-J5-F 第二轮：旧 RESUME 重放、僵尸开户、RESUME 半途后开户、从未开户的停用租户恢复（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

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

  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const suspend = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.suspend', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '风控停用' })
  const resume = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.resume', runId }, { tenantId, requestId, action: 'RESUME' })

  const spyAll = (method: 'provisionTenant' | 'suspendTenant') => SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const callCounts = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) =>
    Object.fromEntries(spies.map(([k, s]) => [k, s.mock.calls.length]))
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)

  const sessionOutcome = async (tenantId: string) => settle(suite.auth.createSession({ tenantId, userId: USER, ttlSec: 60 }))

  // 把该租户 RUNNING 状态的步骤 started_at 推到 20 分钟前（超过 15 分钟租约），等价于外部调用已挂起 20 分钟。
  const ageRunningSteps = async (tenantId: string) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      SET ROLE app_platform; UPDATE provision_run SET started_at = now() - interval '20 minutes' WHERE tenant_id = '${tenantId}' AND status = 'RUNNING'; RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;`)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 12 }, (_, i) => `('${TEN(i + 1)}','fixj5f-r2-${i + 1}','FixJ5 F R2 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(
      ',',
    )
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5f-r2-staff@platform.example','运维',now());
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

  // ---------------- R2-1 ----------------
  it(
    'R2-1) 部分失败的旧 RESUME 在较新的 SUSPEND 之后重放（两次）：不恢复任何系统、不报 completed:true，外部仍 forbidden；之后新号开户 invalid_state；别的租户不受影响',
    async () => {
      const tid = TEN(1)
      const other = TEN(2)
      expect((await provision(other, req(100), 'r21-other-prov')).completed).toBe(true)

      expect((await provision(tid, req(1), 'r21-prov')).completed).toBe(true)
      expect((await suspend(tid, req(2), 'r21-susp')).completed).toBe(true)

      const failOnce = vi.spyOn(suite.auth, 'provisionTenant').mockRejectedValueOnce(new Error('logto 超时'))
      const r1 = await resume(tid, req(3), 'r21-resume')
      failOnce.mockRestore()
      expect(r1.completed).toBe(false)
      expect(r1.failedSystems).toContain('logto')

      expect((await suspend(tid, req(4), 'r21-susp2')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))

      for (const attempt of [1, 2]) {
        const provSpies = spyAll('provisionTenant')
        const replay = await settle(resume(tid, req(3), `r21-resume-replay-${attempt}`))
        if (replay.ok) {
          expect(replay.value.completed).not.toBe(true)
          expect(replay.value.updatedSystems).toEqual([])
        } else {
          expect(replay.code).toBe('invalid_state')
        }
        expect(callCounts(provSpies)).toEqual(Object.fromEntries(ALL_SYSTEMS.map((k) => [k, 0])))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        vi.restoreAllMocks()
      }

      const provSpies = spyAll('provisionTenant')
      const p = await settle(provision(tid, req(5), 'r21-prov-new'))
      expect(p).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(totalCalls(provSpies)).toBe(0)
      expect(await stepRows(tid, 'PROVISION', req(5))).toEqual([])
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      // 跨租户：另一个租户保持开通，不被本租户的重放波及
      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(other)).toMatchObject({ ok: true })
    },
    DB_TIMEOUT,
  )

  // ---------------- R2-2 ----------------
  it(
    'R2-2) 超过租约的僵尸开户在停用完成后才返回：开户不报 completed:true、不再开其余系统，外部仍 forbidden、映射无 ACTIVE；之后新号开户 invalid_state；别的租户不受影响',
    async () => {
      const tid = TEN(3)
      const other = TEN(4)
      expect((await provision(other, req(200), 'r22-other-prov')).completed).toBe(true)

      const gate = deferred()
      const entered = deferred()
      const origAuthProvision = suite.auth.provisionTenant.bind(suite.auth)
      const provSpies = spyAll('provisionTenant')
      const logtoSpy = provSpies.find(([k]) => k === 'logto')?.[1]
      if (!logtoSpy) throw new Error('logto spy 缺失')
      // 第一次 logto 开户挂起，直到 gate 放行后才真正执行外部开户（模拟外部调用迟迟不返回，停用之后才落地）
      logtoSpy.mockImplementationOnce(async (...args: unknown[]) => {
        entered.resolve()
        await gate.promise
        return origAuthProvision(...(args as Parameters<typeof suite.auth.provisionTenant>))
      })

      const inflight = settle(provision(tid, req(20), 'r22-prov'))
      await Promise.race([
        entered.promise,
        inflight.then((x) => {
          throw new Error(`开户在 logto 挂起之前就结束了：${JSON.stringify(x)}`)
        }),
      ])
      await ageRunningSteps(tid)

      const s = await suspend(tid, req(21), 'r22-susp')
      expect(s.completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const othersAfterSuspend = callCounts(provSpies.filter(([k]) => k !== 'logto'))
      gate.resolve()
      const z = await inflight

      if (z.ok) expect(z.value.completed).not.toBe(true)
      // 僵尸开户放行后，不得再对其余系统调用 provisionTenant
      expect(callCounts(provSpies.filter(([k]) => k !== 'logto'))).toEqual(othersAfterSuspend)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      const maps = await mappingStatuses(tid)
      expect(Object.values(maps)).not.toContain('ACTIVE')

      vi.restoreAllMocks()
      const provSpies2 = spyAll('provisionTenant')
      const p2 = await settle(provision(tid, req(22), 'r22-prov-new'))
      expect(p2).toMatchObject({ ok: false, code: 'invalid_state' })
      expect(totalCalls(provSpies2)).toBe(0)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(Object.values(await mappingStatuses(tid))).not.toContain('ACTIVE')

      // 跨租户：补停只针对本租户
      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(other)).toMatchObject({ ok: true })
    },
    DB_TIMEOUT,
  )

  // ---------------- R2-3 ----------------
  it(
    'R2-3) RESUME 中途失败（logto 仍 SUSPENDED）后，新号开户抛 invalid_state，不调 provisionTenant，外部仍停用；重放该开户请求结果相同',
    async () => {
      const tid = TEN(5)
      expect((await provision(tid, req(40), 'r23-prov')).completed).toBe(true)
      expect((await suspend(tid, req(41), 'r23-susp')).completed).toBe(true)

      const failOnce = vi.spyOn(suite.auth, 'provisionTenant').mockRejectedValueOnce(new Error('logto 超时'))
      const r = await resume(tid, req(42), 'r23-resume')
      failOnce.mockRestore()
      expect(r.completed).toBe(false)
      expect((await mappingStatuses(tid)).logto).toBe('SUSPENDED')
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      for (const attempt of [1, 2]) {
        const provSpies = spyAll('provisionTenant')
        const p = await settle(provision(tid, req(43), `r23-prov-new-${attempt}`))
        expect(p).toMatchObject({ ok: false, code: 'invalid_state' })
        expect(totalCalls(provSpies)).toBe(0)
        expect(await stepRows(tid, 'PROVISION', req(43))).toEqual([])
        expect((await mappingStatuses(tid)).logto).toBe('SUSPENDED')
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
        vi.restoreAllMocks()
      }
    },
    DB_TIMEOUT,
  )

  // ---------------- R2-4 ----------------
  it(
    'R2-4) 从未开户就被停用的租户：显式 RESUME 后，新号开户 completed:true、createSession 可用（不允许 RESUME 报完成而开户仍被拒的死局）',
    async () => {
      const tid = TEN(6)
      expect((await suspend(tid, req(60), 'r24-susp')).completed).toBe(true)
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const r = await resume(tid, req(61), 'r24-resume')
      expect(r.completed).toBe(true)

      const p = await settle(provision(tid, req(62), 'r24-prov'))
      expect(p).toMatchObject({ ok: true, value: { completed: true } })
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
      expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))

      // 同一开户请求重放：仍为完成，外部仍可用
      const p2 = await settle(provision(tid, req(62), 'r24-prov-replay'))
      expect(p2).toMatchObject({ ok: true, value: { completed: true } })
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
    },
    DB_TIMEOUT,
  )
})
