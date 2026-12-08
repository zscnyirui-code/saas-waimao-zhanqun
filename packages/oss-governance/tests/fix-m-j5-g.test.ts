// 由非实现方编写的锁定验收测试（FIX-M-J5-G）。实现者不得修改本文件（J2-03，指纹锁定在 .eng/test-locks/locks-fix-m-j5-g-tests.json）。
// 依据：docs/engineering/fix-m-j5-g-spec.md；背景为 docs/engineering/reviews/FIX-M-J5-F-cross-review.md 的低-A、B、C、F。
// 已有锁定测试（fix-m-j5-f*.test.ts 等）保持不变、继续全绿。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），所有事务串行，咨询锁的真实并发交错测不到：未在真实 PostgreSQL 验证。
// 9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（按规格字面）：
// - A 停用结果作废：SUSPEND 步骤卡住超过租约（15 分钟）期间，同租户用新 requestId 成功完成 RESUME；之后僵尸停用落地：
//   该次停用返回 completed:false；卡住的那个系统的步骤为 FAILED，last_error 含固定文案“已被后续恢复取代”，映射不被写成 SUSPENDED；
//   其后的系统不再调用 suspendTenant、映射保持 ACTIVE；不写该 requestId 的 j5.tenant.suspended 审计。
//   没有后续 RESUME（或 RESUME 发生在别的租户）时，迟到的停用照常 completed:true（不误判）。
// - B 先后顺序：取得租户咨询锁之后才确定步骤的先后（clock_timestamp() 写 created_at，或单调序列列）。测试把停用起步事务在
//   取锁前人为拖慢（事务开始时间 now() 早、取锁晚），再把旧 RESUME 的步骤时间放到“停用事务开始之后、取锁之前”，模拟旧 RESUME
//   在停用等锁期间跑完。之后旧 RESUME 同号重放必须抛 'invalid_state'，且不再对任何系统调用 provisionTenant，收款系统映射保持 SUSPENDED。
// - C 补停失败可见：僵尸开户/恢复落地被判废、补停（suspendTenant）失败时：写一条审计 action = 'TENANT_SUSPEND_BACKFILL_FAILED'
//   （本租户，行内含系统名，不含外部原始报错）；返回值带 backfillFailedSystems 数组并含该系统名。补停成功时不写该审计、
//   backfillFailedSystems 不含该系统。同号停用重放补停成功后不再追加该审计。
// - F 重放删除复核留痕：同号重放已完成的删除、复核发现残留而补删时，该系统写一条 provision_run 步骤：action = 'DELETE'、
//   idempotency_key = 'delete-recheck:<tenant>:<system>:<sourceRunId>'（sourceRunId 为该系统原 DELETE 成功步骤的 id），
//   成功为 SUCCEEDED 并新增至少一条本租户、含系统名的审计；补删失败为 FAILED、last_error 非空，系统名进 failedSystems。
//   多次重放：同一幂等键只有一行，失败后重放沿用该行转为 SUCCEEDED；无新残留的重放不再追加审计。
// 每组都覆盖跨租户：别的租户不受影响。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `9a${String(n).padStart(6, '0')}-0000-4000-8000-00000000009a`
const STAFF = 'e89a0000-2222-4000-8000-000000000009'
const req = (n: number) => `a89a0000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-G 独立验收核验' }
const USER = 'u-fix-m-j5-g'
const DB_TIMEOUT = 120_000
const BACKFILL_AUDIT = 'TENANT_SUSPEND_BACKFILL_FAILED'
const SUPERSEDED_TEXT = '已被后续恢复取代'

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
// 停用/恢复的遍历顺序（实现里 MANAGED_R1_SYSTEMS 的顺序）里排在 chatwoot 之后的系统
const AFTER_CHATWOOT = ['trigger-dev', 'umami', 'langfuse', 'hyperswitch']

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

// 停用起步事务在第一次取租户咨询锁之前被拖慢：先记下事务开始时间 now()，再等 300ms 才真正取锁
interface LagProbe {
  txStart: string | null
}
function lagBeforeFirstLock(base: Db, probe: LagProbe): Db {
  let armed = true
  const wrapTx = (tx: Tx): Tx =>
    new Proxy(tx, {
      get(target, prop) {
        if (prop === 'query') {
          return async (text: string, params?: readonly unknown[]) => {
            if (armed && typeof text === 'string' && text.includes('pg_advisory_xact_lock')) {
              armed = false
              const r = await target.query<{ ts: string }>(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts`)
              probe.txStart = r.rows[0]?.ts ?? null
              await sleep(300)
            }
            return target.query(text, params)
          }
        }
        const v = Reflect.get(target, prop, target) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'asSystem') {
        return <T>(ctx: Parameters<Db['asSystem']>[0], fn: (tx: Tx) => Promise<T>) => target.asSystem(ctx, (tx) => fn(wrapTx(tx)))
      }
      const v = Reflect.get(target, prop, target) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
}

describe('FIX-M-J5-G：停用结果作废、取锁后定先后、补停失败可见、重放删除复核留痕（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const mappingStatuses = async (tenantId: string) =>
    Object.fromEntries((await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED').map((m) => [m.system, m.status]))
  const allMapped = (status: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, status]))
  const auditRows = async (tenantId: string, action?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; action: string; target_id: string | null; metadata: unknown }>(
          `SELECT id::text AS id, action, target_id::text AS target_id, metadata FROM audit_log
            WHERE tenant_id = $1 AND ($2::text IS NULL OR action = $2) ORDER BY id`,
          [tenantId, action ?? null],
        ),
      )
    ).rows
  const auditCountByRequest = async (tenantId: string, action: string, requestId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2 AND metadata->>'requestId' = $3`, [
          tenantId,
          action,
          requestId,
        ]),
      )
    ).rows[0]?.c ?? -1
  const steps = async (tenantId: string, where: string, params: readonly unknown[] = []) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; system: string; action: string; status: string; last_error: string | null; attempts: number; idempotency_key: string }>(
          `SELECT id::text AS id, system, action, status, last_error, attempts, idempotency_key FROM provision_run WHERE tenant_id = $1 AND ${where}`,
          [tenantId, ...params],
        ),
      )
    ).rows

  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const suspend = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.transitionTenantSystems({ workflowKey: 'j5.tenant.suspend', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '风控停用' })
  const resume = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.resume', runId }, { tenantId, requestId, action: 'RESUME' })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销' })
  const sessionOutcome = async (tenantId: string) => settle(suite.auth.createSession({ tenantId, userId: USER, ttlSec: 60 }))

  // 把该租户 RUNNING 步骤的 started_at 推到 20 分钟前（超过 15 分钟租约），等价于外部调用已挂起 20 分钟
  const ageRunningSteps = async (tenantId: string) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      SET ROLE app_platform; UPDATE provision_run SET started_at = now() - interval '20 minutes' WHERE tenant_id = '${tenantId}' AND status = 'RUNNING'; RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;`)
  }

  // 指定适配器的下一次某方法调用挂起，gate 放行后才真正执行外部操作
  const hangNext = (adapter: TenantSystemLifecycle, method: 'provisionTenant' | 'suspendTenant') => {
    const gate = deferred()
    const entered = deferred()
    const orig = (adapter[method] as (...a: unknown[]) => Promise<unknown>).bind(adapter)
    vi.spyOn(adapter, method).mockImplementationOnce((async (...args: unknown[]) => {
      entered.resolve()
      await gate.promise
      return orig(...args)
    }) as never)
    return { gate, entered }
  }
  const waitEntered = async (entered: Promise<void>, inflight: Promise<unknown>, label: string) => {
    await Promise.race([
      entered,
      inflight.then((x) => {
        throw new Error(`${label} 在外部调用挂起之前就结束了：${JSON.stringify(x)}`)
      }),
    ])
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 24 }, (_, i) => `('${TEN(i + 1)}','fixj5g-${i + 1}','FixJ5 G ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5g-staff@platform.example','运维',now());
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

  // ================= A 停用结果作废 =================
  describe('A 停用结果作废', () => {
    it(
      'A-1) 超租约的僵尸 SUSPEND 在较新的 RESUME 完成后落地：completed:false，卡住系统步骤 FAILED 且 last_error 为“已被后续恢复取代”，后续系统不再停用，不写停用审计',
      async () => {
        const tid = TEN(1)
        const other = TEN(2)
        expect((await provision(tid, req(10), 'a1-prov')).completed).toBe(true)
        expect((await provision(other, req(15), 'a1-other-prov')).completed).toBe(true)

        const { gate, entered } = hangNext(suite.inbox, 'suspendTenant')
        const inflight = settle(suspend(tid, req(11), 'a1-susp'))
        await waitEntered(entered.promise, inflight, '停用')
        await ageRunningSteps(tid)

        const r = await resume(tid, req(12), 'a1-resume')
        expect(r.completed).toBe(true)
        expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))

        const laterSpies = SYSTEM_ADAPTERS.filter(([k]) => AFTER_CHATWOOT.includes(k)).map(([k, pick]) => [k, vi.spyOn(pick(suite), 'suspendTenant')] as const)
        gate.resolve()
        const z = await inflight
        expect(z.ok).toBe(true)
        if (!z.ok) return
        expect(z.value.completed).toBe(false)
        expect(z.value.updatedSystems).not.toContain('chatwoot')

        // 卡住的系统：步骤 FAILED，固定文案
        const chat = await steps(tid, `action = 'SUSPEND' AND request_id = $2 AND system = 'chatwoot'`, [req(11)])
        expect(chat).toHaveLength(1)
        expect(chat[0]?.status).toBe('FAILED')
        expect(chat[0]?.last_error ?? '').toContain(SUPERSEDED_TEXT)

        // 后续系统：不调外部、映射保持 ACTIVE、没有成功的停用步骤
        for (const [k, spy] of laterSpies) expect(spy.mock.calls.length, `${k} 不应再被停用`).toBe(0)
        expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
        const laterOk = await steps(tid, `action = 'SUSPEND' AND request_id = $2 AND status = 'SUCCEEDED' AND system = ANY($3::text[])`, [
          req(11),
          ['chatwoot', ...AFTER_CHATWOOT],
        ])
        expect(laterOk).toEqual([])

        // 不写停用审计
        expect(await auditCountByRequest(tid, 'j5.tenant.suspended', req(11))).toBe(0)

        // 跨租户：别的租户保持开通
        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
        expect(await sessionOutcome(other)).toMatchObject({ ok: true })
      },
      DB_TIMEOUT,
    )

    it(
      'A-2) 被作废的旧停用同号重放多次：每次都抛 invalid_state、不写停用审计；随后新 requestId 停用仍能 completed:true',
      async () => {
        const tid = TEN(3)
        expect((await provision(tid, req(20), 'a2-prov')).completed).toBe(true)
        const { gate, entered } = hangNext(suite.inbox, 'suspendTenant')
        const inflight = settle(suspend(tid, req(21), 'a2-susp'))
        await waitEntered(entered.promise, inflight, '停用')
        await ageRunningSteps(tid)
        expect((await resume(tid, req(22), 'a2-resume')).completed).toBe(true)
        gate.resolve()
        const z = await inflight
        expect(z.ok && z.value.completed).toBe(false)

        for (const n of [1, 2]) {
          const replay = await settle(suspend(tid, req(21), `a2-replay-${n}`))
          expect(replay).toMatchObject({ ok: false, code: 'invalid_state' })
        }
        expect(await auditCountByRequest(tid, 'j5.tenant.suspended', req(21))).toBe(0)

        const fresh = await suspend(tid, req(23), 'a2-susp-new')
        expect(fresh.completed).toBe(true)
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
        expect(await auditCountByRequest(tid, 'j5.tenant.suspended', req(23))).toBe(1)
      },
      DB_TIMEOUT,
    )

    it(
      'A-3) 正向与跨租户：僵尸 SUSPEND 期间只有别的租户做了 RESUME，本租户没有后续恢复，迟到的停用照常 completed:true 并写一次停用审计',
      async () => {
        const tid = TEN(4)
        const other = TEN(5)
        expect((await provision(tid, req(30), 'a3-prov')).completed).toBe(true)
        expect((await provision(other, req(35), 'a3-other-prov')).completed).toBe(true)
        expect((await suspend(other, req(36), 'a3-other-susp')).completed).toBe(true)

        const { gate, entered } = hangNext(suite.inbox, 'suspendTenant')
        const inflight = settle(suspend(tid, req(31), 'a3-susp'))
        await waitEntered(entered.promise, inflight, '停用')
        await ageRunningSteps(tid)
        // 别的租户在此期间成功恢复
        expect((await resume(other, req(37), 'a3-other-resume')).completed).toBe(true)

        gate.resolve()
        const z = await inflight
        expect(z).toMatchObject({ ok: true, value: { completed: true } })
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
        expect(await auditCountByRequest(tid, 'j5.tenant.suspended', req(31))).toBe(1)
        // 同号重放不重复写审计
        expect((await suspend(tid, req(31), 'a3-susp-replay')).completed).toBe(true)
        expect(await auditCountByRequest(tid, 'j5.tenant.suspended', req(31))).toBe(1)

        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
        expect(await sessionOutcome(other)).toMatchObject({ ok: true })
      },
      DB_TIMEOUT,
    )
  })

  // ================= B 取锁后定先后 =================
  describe('B 先后顺序以取锁为准', () => {
    // 准备：开户 → 停用 S1 → RESUME X 只恢复到一部分（收款系统失败）
    const prepPartialResume = async (tid: string, base: number, label: string) => {
      expect((await provision(tid, req(base), `${label}-prov`)).completed).toBe(true)
      expect((await suspend(tid, req(base + 1), `${label}-s1`)).completed).toBe(true)
      vi.spyOn(suite.payment, 'provisionTenant').mockRejectedValueOnce(new Error('临时故障'))
      const x = await resume(tid, req(base + 2), `${label}-x`)
      expect(x.completed).toBe(false)
      expect(x.failedSystems).toContain('hyperswitch')
      vi.restoreAllMocks()
    }

    it(
      'B-1) 停用事务早开始、晚取锁，旧 RESUME 在其等锁期间跑完：旧 RESUME 同号重放（两次）抛 invalid_state，不调 provisionTenant，收款系统保持 SUSPENDED',
      async () => {
        const tid = TEN(6)
        const other = TEN(7)
        expect((await provision(other, req(45), 'b1-other-prov')).completed).toBe(true)
        await prepPartialResume(tid, 40, 'b1')

        const probe: LagProbe = { txStart: null }
        const lagGov = createPgOssGovernanceService({ db: lagBeforeFirstLock(t.db, probe), suite })
        const s2 = await suspend(tid, req(43), 'b1-s2', lagGov)
        expect(s2.completed).toBe(true)
        expect(probe.txStart).not.toBeNull()

        // 旧 RESUME X 的步骤时间放到“S2 事务开始之后 150ms”：在 S2 取锁（开始后 ≥300ms）之前
        await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
          SET ROLE app_platform;
          UPDATE provision_run SET created_at = '${probe.txStart}'::timestamptz + interval '150 milliseconds'
           WHERE tenant_id = '${tid}' AND action = 'RESUME' AND request_id = '${req(42)}';
          RESET ROLE;
          ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;`)

        const provSpies = SYSTEM_ADAPTERS.map(([k, pick]) => [k, vi.spyOn(pick(suite), 'provisionTenant')] as const)
        for (const n of [1, 2]) {
          const replay = await settle(resume(tid, req(42), `b1-x-replay-${n}`))
          expect(replay).toMatchObject({ ok: false, code: 'invalid_state' })
        }
        for (const [k, spy] of provSpies) expect(spy.mock.calls.length, `${k} 不应被重新开通`).toBe(0)
        expect((await mappingStatuses(tid)).hyperswitch).toBe('SUSPENDED')
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
        expect(await sessionOutcome(other)).toMatchObject({ ok: true })
      },
      DB_TIMEOUT,
    )

    it(
      'B-2) 对照（不倒置）：较新的停用之后，旧 RESUME 同号重放抛 invalid_state',
      async () => {
        const tid = TEN(8)
        await prepPartialResume(tid, 50, 'b2')
        expect((await suspend(tid, req(53), 'b2-s2')).completed).toBe(true)
        expect(await settle(resume(tid, req(52), 'b2-x-replay'))).toMatchObject({ ok: false, code: 'invalid_state' })
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
      },
      DB_TIMEOUT,
    )

    it(
      'B-3) 正向：取锁前被拖慢的停用照常完成，之后新 requestId 的 RESUME 能 completed:true 并全部恢复',
      async () => {
        const tid = TEN(9)
        await prepPartialResume(tid, 60, 'b3')
        const probe: LagProbe = { txStart: null }
        const lagGov = createPgOssGovernanceService({ db: lagBeforeFirstLock(t.db, probe), suite })
        expect((await suspend(tid, req(63), 'b3-s2', lagGov)).completed).toBe(true)
        expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
        const r = await resume(tid, req(64), 'b3-resume')
        expect(r.completed).toBe(true)
        expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
        expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
      },
      DB_TIMEOUT,
    )
  })

  // ================= C 补停失败可见 =================
  describe('C 补停失败可见', () => {
    const RAW_ERR = 'logto 503 upstream raw body token=zz-raw-c-marker'

    it(
      'C-1) 僵尸开户落地被判废、补停失败：写一条 TENANT_SUSPEND_BACKFILL_FAILED 审计（含系统名、不含原始报错），返回 backfillFailedSystems 含 logto；同号停用重放补停成功后不再追加；别的租户无该审计',
      async () => {
        const tid = TEN(10)
        const other = TEN(11)
        expect((await provision(other, req(75), 'c1-other-prov')).completed).toBe(true)

        const { gate, entered } = hangNext(suite.auth, 'provisionTenant')
        const inflight = settle(provision(tid, req(70), 'c1-prov'))
        await waitEntered(entered.promise, inflight, '开户')
        await ageRunningSteps(tid)
        expect((await suspend(tid, req(71), 'c1-susp')).completed).toBe(true)

        vi.spyOn(suite.auth, 'suspendTenant').mockRejectedValueOnce(new Error(RAW_ERR))
        gate.resolve()
        const z = await inflight
        expect(z.ok).toBe(true)
        if (!z.ok) return
        expect(z.value.completed).toBe(false)
        const bf = (z.value as { backfillFailedSystems?: unknown }).backfillFailedSystems
        expect(Array.isArray(bf)).toBe(true)
        expect(bf).toContain('logto')
        vi.restoreAllMocks()

        const rows = await auditRows(tid, BACKFILL_AUDIT)
        expect(rows).toHaveLength(1)
        const rowText = JSON.stringify(rows[0])
        expect(rowText).toContain('logto')
        expect(rowText).not.toContain('zz-raw-c-marker')
        expect(rowText).not.toContain('upstream raw body')

        // 同号停用重放（两次）：补停成功，外部停住，不追加补停失败审计
        for (const n of [1, 2]) {
          const replay = await suspend(tid, req(71), `c1-replay-${n}`)
          expect(replay.completed).toBe(true)
        }
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
        expect(await auditRows(tid, BACKFILL_AUDIT)).toHaveLength(1)

        expect(await auditRows(other, BACKFILL_AUDIT)).toHaveLength(0)
        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      },
      DB_TIMEOUT,
    )

    it(
      'C-2) 僵尸 RESUME 落地被判废、补停失败：同样写 TENANT_SUSPEND_BACKFILL_FAILED 审计，返回 backfillFailedSystems 含 logto',
      async () => {
        const tid = TEN(12)
        expect((await provision(tid, req(80), 'c2-prov')).completed).toBe(true)
        expect((await suspend(tid, req(81), 'c2-s1')).completed).toBe(true)

        const { gate, entered } = hangNext(suite.auth, 'provisionTenant')
        const inflight = settle(resume(tid, req(82), 'c2-resume'))
        await waitEntered(entered.promise, inflight, '恢复')
        await ageRunningSteps(tid)
        expect((await suspend(tid, req(83), 'c2-s2')).completed).toBe(true)

        vi.spyOn(suite.auth, 'suspendTenant').mockRejectedValueOnce(new Error(RAW_ERR))
        gate.resolve()
        const z = await inflight
        expect(z.ok).toBe(true)
        if (!z.ok) return
        expect(z.value.completed).toBe(false)
        const bf = (z.value as { backfillFailedSystems?: unknown }).backfillFailedSystems
        expect(Array.isArray(bf)).toBe(true)
        expect(bf).toContain('logto')

        const rows = await auditRows(tid, BACKFILL_AUDIT)
        expect(rows).toHaveLength(1)
        expect(JSON.stringify(rows[0])).toContain('logto')
        expect(JSON.stringify(rows[0])).not.toContain('zz-raw-c-marker')
      },
      DB_TIMEOUT,
    )

    it(
      'C-3) 正向：僵尸开户落地被判废、补停成功：不写 TENANT_SUSPEND_BACKFILL_FAILED，backfillFailedSystems 不含 logto，外部已停住',
      async () => {
        const tid = TEN(13)
        const { gate, entered } = hangNext(suite.auth, 'provisionTenant')
        const inflight = settle(provision(tid, req(90), 'c3-prov'))
        await waitEntered(entered.promise, inflight, '开户')
        await ageRunningSteps(tid)
        expect((await suspend(tid, req(91), 'c3-susp')).completed).toBe(true)
        gate.resolve()
        const z = await inflight
        expect(z.ok).toBe(true)
        if (!z.ok) return
        expect(z.value.completed).toBe(false)
        const bf = (z.value as { backfillFailedSystems?: unknown }).backfillFailedSystems
        expect((bf as string[] | undefined) ?? []).not.toContain('logto')
        expect(await auditRows(tid, BACKFILL_AUDIT)).toHaveLength(0)
        expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      },
      DB_TIMEOUT,
    )
  })

  // ================= F 重放删除复核留痕 =================
  describe('F 重放删除复核留痕', () => {
    const sourceDeleteRunId = async (tid: string, requestId: string, system: string) => {
      const rows = await steps(tid, `action = 'DELETE' AND request_id = $2 AND system = $3 AND status = 'SUCCEEDED'`, [requestId, system])
      expect(rows).toHaveLength(1)
      return rows[0]?.id ?? ''
    }
    const recheckSteps = (tid: string, key: string) => steps(tid, `idempotency_key = $2`, [key])

    it(
      'F-1) 同号重放已完成删除、umami 有残留补删成功：写一条 DELETE 步骤（幂等键 delete-recheck:<tenant>:umami:<sourceRunId>，SUCCEEDED）并写审计；再重放两次只有一行、审计不再增加；别的租户不受影响',
      async () => {
        const tid = TEN(14)
        const other = TEN(15)
        expect((await provision(tid, req(100), 'f1-prov')).completed).toBe(true)
        expect((await provision(other, req(105), 'f1-other-prov')).completed).toBe(true)
        expect((await del(tid, req(101), 'f1-del')).completed).toBe(true)
        const src = await sourceDeleteRunId(tid, req(101), 'umami')
        const key = `delete-recheck:${tid}:umami:${src}`

        await suite.analytics.provisionTenant(tid, 'zombie-f1')
        expect(await suite.analytics.hasAnyTenantData(tid)).toBe(true)
        const auditBefore = new Set((await auditRows(tid)).map((r) => r.id))

        const r1 = await del(tid, req(101), 'f1-replay-1')
        expect(r1.completed).toBe(true)
        expect(await suite.analytics.hasAnyTenantData(tid)).toBe(false)

        const rs = await recheckSteps(tid, key)
        expect(rs).toHaveLength(1)
        expect(rs[0]).toMatchObject({ action: 'DELETE', system: 'umami', status: 'SUCCEEDED' })

        const newAudits = (await auditRows(tid)).filter((r) => !auditBefore.has(r.id))
        expect(newAudits.length).toBeGreaterThanOrEqual(1)
        expect(newAudits.some((r) => JSON.stringify(r).includes('umami'))).toBe(true)
        const auditAfterFirst = (await auditRows(tid)).length

        for (const n of [2, 3]) {
          expect((await del(tid, req(101), `f1-replay-${n}`)).completed).toBe(true)
        }
        expect(await recheckSteps(tid, key)).toHaveLength(1)
        expect((await auditRows(tid)).length).toBe(auditAfterFirst)

        // 跨租户：别的租户没有复核步骤、数据与映射都在
        expect(await steps(other, `idempotency_key LIKE 'delete-recheck:%'`)).toEqual([])
        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
        expect(await suite.analytics.hasAnyTenantData(other)).toBe(true)
      },
      DB_TIMEOUT,
    )

    it(
      'F-2) 补删抛错：completed:false、failedSystems 含 umami，复核步骤 FAILED 且 last_error 非空；适配器恢复后同号重放沿用同一行转 SUCCEEDED，残留清空',
      async () => {
        const tid = TEN(16)
        const other = TEN(17)
        expect((await provision(tid, req(110), 'f2-prov')).completed).toBe(true)
        expect((await provision(other, req(115), 'f2-other-prov')).completed).toBe(true)
        expect((await del(tid, req(111), 'f2-del')).completed).toBe(true)
        const src = await sourceDeleteRunId(tid, req(111), 'umami')
        const key = `delete-recheck:${tid}:umami:${src}`

        await suite.analytics.provisionTenant(tid, 'zombie-f2')
        vi.spyOn(suite.analytics, 'purgeTenantData').mockRejectedValueOnce(new Error('umami 外部 5xx'))
        const r1 = await del(tid, req(111), 'f2-replay-1')
        expect(r1.completed).toBe(false)
        expect(r1.failedSystems).toContain('umami')
        vi.restoreAllMocks()

        const failed = await recheckSteps(tid, key)
        expect(failed).toHaveLength(1)
        expect(failed[0]).toMatchObject({ action: 'DELETE', system: 'umami', status: 'FAILED' })
        expect(typeof failed[0]?.last_error).toBe('string')
        expect((failed[0]?.last_error ?? '').trim().length).toBeGreaterThan(0)

        const r2 = await del(tid, req(111), 'f2-replay-2')
        expect(r2.completed).toBe(true)
        expect(r2.failedSystems).toEqual([])
        expect(await suite.analytics.hasAnyTenantData(tid)).toBe(false)
        const ok = await recheckSteps(tid, key)
        expect(ok).toHaveLength(1)
        expect(ok[0]?.id).toBe(failed[0]?.id)
        expect(ok[0]?.status).toBe('SUCCEEDED')
        expect(ok[0]?.attempts ?? 0).toBeGreaterThanOrEqual(2)

        expect((await del(tid, req(111), 'f2-replay-3')).completed).toBe(true)
        expect(await recheckSteps(tid, key)).toHaveLength(1)

        expect(await steps(other, `idempotency_key LIKE 'delete-recheck:%'`)).toEqual([])
        expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      },
      DB_TIMEOUT,
    )

    it(
      'F-3) 回归：重放已完成删除且无残留：completed:true，不调 purgeTenantData，复核步骤（若有）不为 FAILED',
      async () => {
        const tid = TEN(18)
        expect((await provision(tid, req(120), 'f3-prov')).completed).toBe(true)
        expect((await del(tid, req(121), 'f3-del')).completed).toBe(true)
        const src = await sourceDeleteRunId(tid, req(121), 'umami')
        const purgeSpy = vi.spyOn(suite.analytics, 'purgeTenantData')
        const r = await del(tid, req(121), 'f3-replay')
        expect(r.completed).toBe(true)
        expect(purgeSpy.mock.calls.length).toBe(0)
        const rs = await recheckSteps(tid, `delete-recheck:${tid}:umami:${src}`)
        expect(rs.length).toBeLessThanOrEqual(1)
        for (const row of rs) expect(row.status).toBe('SUCCEEDED')
      },
      DB_TIMEOUT,
    )
  })
})
