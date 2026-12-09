// 由非实现方编写的锁定验收测试（FIX-M-J5-G 第二轮，安全预审中-1）。实现者不得修改本文件
// （J2-03，指纹锁定在 .eng/test-locks/locks-fix-m-j5-g-round2-tests.json）。
// 依据：docs/engineering/fix-m-j5-g-spec.md 的 A 条（“开户不解除停用，不算；预审中-1”）。
// 只有本步骤创建之后同租户“成功完成的 RESUME”才能把停用判废；成功的 PROVISION 不能。
// 运行在进程内 PGlite 上，所有事务串行：未在真实 PostgreSQL 验证。9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 场景：开户 → 停用 S 时 9 个系统 suspendTenant 全部抛错（无一停成）→ 用新 requestId 开户成功 → 同号重放 S。
// 期望：重放 completed:true，全部系统映射 SUSPENDED，外部已停（logto 拒绝建会话），停用审计只写一次；多次重放只生效一次。
// 对照：中间是成功的新号 RESUME 时，旧停用重放仍按 A 被判废（回归）。跨租户：别的租户开户不影响本租户。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `9b${String(n).padStart(6, '0')}-0000-4000-8000-00000000009b`
const STAFF = 'e89b0000-2222-4000-8000-000000000009'
const req = (n: number) => `a89b0000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-G 第二轮独立验收核验' }
const USER = 'u-fix-m-j5-g-r2'
const DB_TIMEOUT = 120_000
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

type Outcome<T> = { ok: true; value: T } | { ok: false; code: unknown; message: string }
const settle = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (e: unknown) => ({ ok: false as const, code: (e as { code?: unknown }).code, message: String((e as Error)?.message) }),
  )

describe('FIX-M-J5-G 第二轮：成功开户不能作废停用，只有成功的 RESUME 才能（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const mappingStatuses = async (tenantId: string) =>
    Object.fromEntries((await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED').map((m) => [m.system, m.status]))
  const allMapped = (status: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, status]))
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
  const suspendSteps = async (tenantId: string, requestId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ system: string; status: string; last_error: string | null }>(
          `SELECT system, status, last_error FROM provision_run WHERE tenant_id = $1 AND action = 'SUSPEND' AND request_id = $2 ORDER BY system`,
          [tenantId, requestId],
        ),
      )
    ).rows

  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const suspend = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.suspend', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '风控停用' })
  const resume = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.resume', runId }, { tenantId, requestId, action: 'RESUME' })
  const sessionOutcome = async (tenantId: string) => settle(suite.auth.createSession({ tenantId, userId: USER, ttlSec: 60 }))

  // 9 个系统的下一次 suspendTenant 全部抛错（外部全线故障），停用一个系统都没停成
  const failAllSuspendsOnce = () => {
    for (const [, pick] of SYSTEM_ADAPTERS) vi.spyOn(pick(suite), 'suspendTenant').mockRejectedValueOnce(new Error('upstream outage'))
  }

  // 开户 → 停用 S 全部失败 → 返回 S 的 requestId
  const provisionThenFailedSuspend = async (tid: string, base: number, tag: string) => {
    expect((await provision(tid, req(base), `${tag}-prov`)).completed).toBe(true)
    failAllSuspendsOnce()
    const s = await suspend(tid, req(base + 1), `${tag}-susp`)
    expect(s.completed).toBe(false)
    vi.restoreAllMocks()
    // 前提核对：确实一个都没停成
    expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
    expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
    return req(base + 1)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 8 }, (_, i) => `('${TEN(i + 1)}','fixj5g-r2-${i + 1}','FixJ5 G R2 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5g-r2-staff@platform.example','运维',now());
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

  it(
    'R2-1) 停用全部失败后用新 requestId 开户成功：停用同号重放必须 completed:true、全部映射 SUSPENDED、logto 拒绝会话、步骤无“已被后续恢复取代”；重放多次只生效一次',
    async () => {
      const tid = TEN(1)
      const s = await provisionThenFailedSuspend(tid, 10, 'r1')

      // 新号开户成功（停用本就没生效，开户闸门放行）
      expect((await provision(tid, req(12), 'r1-prov2')).completed).toBe(true)

      const replay = await settle(suspend(tid, s, 'r1-replay-1'))
      expect(replay).toMatchObject({ ok: true, value: { completed: true } })
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })

      const rows = await suspendSteps(tid, s)
      expect(rows.map((r) => r.system).sort()).toEqual([...ALL_SYSTEMS].sort())
      for (const r of rows) {
        expect(r.status, `${r.system} 停用步骤应成功`).toBe('SUCCEEDED')
        expect(r.last_error ?? '', `${r.system} 不应被判“已被后续恢复取代”`).not.toContain(SUPERSEDED_TEXT)
      }
      expect(await auditCountByRequest(tid, 'j5.tenant.suspended', s)).toBe(1)

      // 再重放两次：照常 completed:true，不重复调外部停用，不重复写审计
      const spies = SYSTEM_ADAPTERS.map(([k, pick]) => [k, vi.spyOn(pick(suite), 'suspendTenant')] as const)
      for (const n of [2, 3]) {
        expect((await suspend(tid, s, `r1-replay-${n}`)).completed).toBe(true)
      }
      for (const [k, spy] of spies) expect(spy.mock.calls.length, `${k} 已停用，重放不应再调外部`).toBe(0)
      expect(await auditCountByRequest(tid, 'j5.tenant.suspended', s)).toBe(1)
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
    },
    DB_TIMEOUT,
  )

  it(
    'R2-2) 对照（回归）：停用全部失败后中间做了成功的新号 RESUME，旧停用同号重放仍按 A 判废：不 completed、映射保持 ACTIVE、会话可建、不写停用审计',
    async () => {
      const tid = TEN(2)
      const s = await provisionThenFailedSuspend(tid, 20, 'r2')

      expect((await resume(tid, req(22), 'r2-resume')).completed).toBe(true)

      for (const n of [1, 2]) {
        const replay = await settle(suspend(tid, s, `r2-replay-${n}`))
        // A 判废：抛 invalid_state（与锁定的 A-2 一致），或返回 completed:false 且步骤记“已被后续恢复取代”
        if (replay.ok) {
          expect(replay.value.completed).toBe(false)
          const rows = await suspendSteps(tid, s)
          expect(rows.some((r) => r.status === 'FAILED' && (r.last_error ?? '').includes(SUPERSEDED_TEXT))).toBe(true)
          expect(rows.filter((r) => r.status === 'SUCCEEDED')).toEqual([])
        } else {
          expect(replay.code).toBe('invalid_state')
        }
      }
      expect(await mappingStatuses(tid)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: true })
      expect(await auditCountByRequest(tid, 'j5.tenant.suspended', s)).toBe(0)
    },
    DB_TIMEOUT,
  )

  it(
    'R2-3) 跨租户：本租户停用全部失败后，只有别的租户新号开户成功，本租户停用同号重放 completed:true、全部 SUSPENDED；别的租户保持开通',
    async () => {
      const tid = TEN(3)
      const other = TEN(4)
      const s = await provisionThenFailedSuspend(tid, 30, 'r3')

      expect((await provision(other, req(35), 'r3-other-prov')).completed).toBe(true)

      const replay = await settle(suspend(tid, s, 'r3-replay'))
      expect(replay).toMatchObject({ ok: true, value: { completed: true } })
      expect(await mappingStatuses(tid)).toEqual(allMapped('SUSPENDED'))
      expect(await sessionOutcome(tid)).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await auditCountByRequest(tid, 'j5.tenant.suspended', s)).toBe(1)

      expect(await mappingStatuses(other)).toEqual(allMapped('ACTIVE'))
      expect(await sessionOutcome(other)).toMatchObject({ ok: true })
      expect(await auditCountByRequest(other, 'j5.tenant.suspended', s)).toBe(0)
    },
    DB_TIMEOUT,
  )
})
