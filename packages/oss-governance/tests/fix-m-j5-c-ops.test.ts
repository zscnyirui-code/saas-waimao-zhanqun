// FIX-M-J5-C 独立验收测试（非实现方编写，J2-03）第二部分：R5 数据库错误映射、R6 恢复覆盖停用时无映射的系统、
// 成功审计去重不可被商户伪造、运营放弃卡住的 RUNNING 步骤。第一部分见 fix-m-j5-c.test.ts。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定：
//
// 5. R5：这些服务调用里冒出的数据库错误不得原样外抛（不得出现 code 'P0001' / '23505' 的驱动错误）：
//    - 触发器 RAISE（P0001）→ AppError（@platform/core），code：请求号已用于别的租户/动作时 'idempotency_conflict'，其余状态机拒绝 'invalid_state'。
//      a) reconcileTenantSystems 复用本租户开户用过的 requestId → AppError 'idempotency_conflict'，不写任何 RECONCILE 行。
//      b) reconcileTenantSystems 遇到有映射但组件被改为 CANDIDATE 的系统 → AppError 'invalid_state'，不写任何 RECONCILE 行。
//    - 唯一约束（23505）：
//      c) reconcileTenantSystems 同号重放：要么幂等返回（runId 与首次相同），要么抛 AppError 'idempotency_conflict'；
//         两种情况都不新增 RECONCILE 行、j5.tenant.reconciled 审计只 1 条。
//      d) 开户时某系统外部返回的编号已映射给别的租户（ext_tenant_map_external_uq 冲突）：不抛错，该系统步骤记 FAILED（不得停在 RUNNING），
//         steps 里该系统 FAILED，completed:false，本租户该系统无映射，对方租户映射原样；外部恢复正常后同号重跑收敛 completed:true。
//
// 6. R6：transitionTenantSystems RESUME 的目标集合 = 本租户“有非 DELETED 映射的系统” ∪ “有 SUCCEEDED 的 SUSPEND 步骤的系统”，
//    再限定组件 ADOPTED。停用时没有映射的系统（例如开户时外部建出对象但调用报错、没留映射的 umami）在恢复时也要调外部恢复
//    （当前适配器约定：恢复 = provisionTenant(tenantId, 幂等键)），步骤 SUCCEEDED，进 updatedSystems，completed:true；
//    RESUME 不建映射（触发器只认 PROVISION）。同号重放不再调外部，j5.tenant.resumed 审计只 1 条；别的租户不受影响。
//
// 7. 成功审计（j5.tenant.provisioned / suspended / resumed / deleted / exported / retention_purged）的“每个请求只写一次”
//    只认平台自己写的那条：判断依据不得是商户角色可写的字段（action、actor_type、metadata）。
//    验收口径：平台审计 = 该 action、metadata.requestId 匹配、staff_id 为系统员工 '00000000-0000-4000-8000-000000000000' 的行。
//    商户成员预先向本租户 audit_log 插入伪造行（actor_type SYSTEM、相同 action、相同 requestId）后，平台的成功审计仍照写 1 条，
//    重放仍只 1 条；伪造 j5.tenant.deleted 不构成墓碑（开户照常）。商户不能为别的租户插审计（RLS）。
//
// 8. 新增导出方法（PgOssGovernanceService 上）：
//      abandonStuckStep(
//        ctx: PlatformCtx,
//        input: { tenantId: string; requestId: string; system: string; reason: string },
//      ): Promise<{ runId: string; status: 'FAILED'; changed: boolean }>
//    - 运营（asPlatform，员工 + 理由）把（tenantId, requestId, system）对应的 RUNNING 步骤置 FAILED，last_error 含 reason；
//      写审计 action 'j5.step.abandoned'，actor_type 'STAFF'，tenant_id 为该租户，target_type 'provision_run'，target_id 为步骤 id，
//      metadata 含 { requestId, system, action, reason }。
//    - reason 去空白后为空 → AppError 'invalid_input'；步骤 RUNNING 且租约未过期（15 分钟内）→ AppError 'invalid_state'（防僵尸调用落地）；
//      步骤已 SUCCEEDED → 'invalid_state'；找不到（含 requestId/system 属于别的租户）→ 'not_found'，且不动别的租户的步骤、不写审计。
//    - 已是 FAILED → 幂等返回 { changed: false }，不重复写审计。
//    - 放弃之后同号重跑开户：该系统若已不在采用中（RETIRED），本请求 completed:true，j5.tenant.provisioned 只 1 条。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { PlatformCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c6${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c6`
const USER = (n: number) => `b6c00000-1111-4000-8000-${String(n).padStart(12, '0')}`
const STAFF = 'e8d00000-2222-4000-8000-000000000009'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const req = (n: number) => `a8d00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 第二部分独立验收核验' }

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

interface AbandonApi {
  abandonStuckStep(
    ctx: PlatformCtx,
    input: { tenantId: string; requestId: string; system: string; reason: string },
  ): Promise<{ runId: string; status: 'FAILED'; changed: boolean }>
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown; code: unknown; isAppError: boolean; message: string }
const settle = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({
      ok: false as const,
      error,
      code: (error as { code?: unknown })?.code,
      isAppError: error instanceof AppError,
      message: String((error as Error)?.message ?? error),
    }),
  )
const describeOutcome = (o: Outcome<unknown>) => (o.ok ? 'resolved' : `${o.isAppError ? 'AppError' : 'raw'}:${String(o.code)}`)

describe('FIX-M-J5-C 第二部分：R5 错误映射、R6 恢复覆盖、审计去重防伪造、放弃卡住步骤（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  const abandon = (ctx: PlatformCtx, input: { tenantId: string; requestId: string; system: string; reason: string }) => {
    const fn = (gov as unknown as Partial<AbandonApi>).abandonStuckStep
    if (typeof fn !== 'function') return Promise.reject(new Error('abandonStuckStep 未实现'))
    return fn.call(gov, ctx, input)
  }

  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const platformAuditCount = async (tenantId: string, action: string, requestId: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2 AND metadata->>'requestId' = $3 AND staff_id = $4`,
        [tenantId, action, requestId, SYSTEM_STAFF],
      ),
    )
    return r.rows[0]?.c ?? -1
  }
  const steps = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; system: string; status: string; request_id: string; last_error: string | null }>(
          `SELECT id, system, status, request_id, last_error FROM provision_run WHERE tenant_id = $1 AND action = $2 ORDER BY system, created_at`,
          [tenantId, action],
        ),
      )
    ).rows
  const setComp = (key: string, status: string) => t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = $2 WHERE key = $1`, [key, status]))
  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const transition = (tenantId: string, requestId: string, action: 'SUSPEND' | 'RESUME', runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action, reason: '欠费冻结' })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const reconcile = (tenantId: string, requestId: string, runId: string) =>
    gov.reconcileTenantSystems({ workflowKey: 'j5.tenant.reconcile', runId }, { tenantId, requestId })
  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const callsBy = (spies: readonly (readonly [string, { mock: { calls: unknown[][] } }])[]) =>
    Object.fromEntries(spies.map(([k, s]) => [k, s.mock.calls.length]))
  const allCount = (n: number) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, n]))

  // 商户成员会话：向本租户 audit_log 追加伪造行（商户角色的 INSERT 策略只校验 tenant_id）
  const forgeAudit = (tenantNo: number, tenantId: string, action: string, requestId: string) =>
    t.db.asTenant({ tenantId: TEN(tenantNo), userId: USER(tenantNo), actor: 'MEMBER' }, (tx) =>
      tx.query(`INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id, metadata) VALUES ($1, 'SYSTEM', $2, 'tenant', $1, $3::jsonb)`, [
        tenantId,
        action,
        JSON.stringify({ requestId, systemCount: 9 }),
      ]),
    )

  // 模拟崩溃：umami 外部开户已成功，记结果的事务前进程死掉 → umami PROVISION 步骤停在 RUNNING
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
    expect((await steps(tenantId, 'PROVISION')).filter((r) => r.status !== 'SUCCEEDED').map((r) => [r.system, r.status])).toEqual([['umami', 'RUNNING']])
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
    const n = 30
    const tenants = Array.from(
      { length: n },
      (_, i) => `('${TEN(i + 1)}','fixj5cops-${i + 1}','FixJ5C Ops ${i + 1} Ltd','测试商户','MY','lighting','1.0')`,
    ).join(',')
    const users = Array.from({ length: n }, (_, i) => `('${USER(i + 1)}','fixj5cops-owner-${i + 1}@example.com','所有者${i + 1}',now())`).join(',')
    const members = Array.from({ length: n }, (_, i) => `('${TEN(i + 1)}','${USER(i + 1)}','OWNER')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${tenants};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ${users};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5cops-staff@platform.example','运维',now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES ${members};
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
    for (const k of ALL_SYSTEMS) await setComp(k, 'ADOPTED')
  })

  // ================================================================ 5. R5 数据库错误映射为 AppError

  it('5a 对账复用本租户开户的 requestId（触发器 P0001）：抛 AppError idempotency_conflict，不写 RECONCILE 行', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1), 'r5a-p')).completed).toBe(true)
    const r = await settle(reconcile(tid, req(1), 'r5a-r'))
    expect(describeOutcome(r)).toBe('AppError:idempotency_conflict')
    expect(await steps(tid, 'RECONCILE')).toEqual([])
  })

  it('5b 对账遇到有映射但组件被改为 CANDIDATE 的系统（触发器 P0001）：抛 AppError invalid_state，不写 RECONCILE 行', async () => {
    const tid = TEN(2)
    expect((await provision(tid, req(2), 'r5b-p')).completed).toBe(true)
    await setComp('langfuse', 'CANDIDATE')
    const r = await settle(reconcile(tid, req(3), 'r5b-r'))
    expect(describeOutcome(r)).toBe('AppError:invalid_state')
    expect(await steps(tid, 'RECONCILE')).toEqual([])
  })

  it('5c 对账同号重放（唯一约束 23505）：不外抛原始错误——幂等返回相同 runId 或 AppError idempotency_conflict；不新增 RECONCILE 行，对账审计只 1 条', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(4), 'r5c-p')).completed).toBe(true)
    const first = await reconcile(tid, req(5), 'r5c-r1')
    expect(first).toHaveLength(9)
    for (let i = 0; i < 2; i++) {
      const again = await settle(reconcile(tid, req(5), `r5c-r${i + 2}`))
      const desc = describeOutcome(again)
      expect(['resolved', 'AppError:idempotency_conflict']).toContain(desc)
      if (again.ok) {
        expect(again.value.map((x) => [x.system, x.runId])).toEqual(first.map((x) => [x.system, x.runId]))
      }
    }
    expect(await steps(tid, 'RECONCILE')).toHaveLength(9)
    expect(await auditCount(tid, 'j5.tenant.reconciled')).toBe(1)
  })

  it('5d 开户时 lago 外部返回的编号已映射给别的租户（23505）：不抛错，lago 步骤 FAILED（不停在 RUNNING），completed:false，本租户无 lago 映射、对方映射原样；外部恢复后同号重跑收敛', async () => {
    const owner = TEN(4)
    const tid = TEN(5)
    expect((await provision(owner, req(6), 'r5d-owner')).completed).toBe(true)
    const ownerMaps = await liveMappings(owner)
    const ownerLago = ownerMaps.find((m) => m.system === 'lago')?.externalId
    expect(ownerLago).toBeTruthy()

    vi.spyOn(suite.billing, 'provisionTenant').mockImplementation(async (a: string) => {
      if (a === tid) return { externalOrgId: String(ownerLago) }
      throw new Error('意外的租户')
    })
    const r = await settle(provision(tid, req(7), 'r5d-1'))
    vi.restoreAllMocks()
    expect(describeOutcome(r)).toBe('resolved')
    if (r.ok) {
      expect(r.value.completed).toBe(false)
      expect(r.value.steps.find((s) => s.system === 'lago')?.status).toBe('FAILED')
      expect(r.value.steps.filter((s) => s.system !== 'lago').every((s) => s.status === 'SUCCEEDED')).toBe(true)
    }
    expect((await steps(tid, 'PROVISION')).find((s) => s.system === 'lago')?.status).toBe('FAILED')
    expect((await liveMappings(tid)).some((m) => m.system === 'lago')).toBe(false)
    expect(await liveMappings(owner)).toEqual(ownerMaps)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(0)

    const again = await provision(tid, req(7), 'r5d-2')
    expect(again.completed).toBe(true)
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
    expect((await liveMappings(tid)).find((m) => m.system === 'lago')?.externalId).not.toBe(ownerLago)
    expect(await liveMappings(owner)).toEqual(ownerMaps)
  })

  // ================================================================ 6. R6 恢复覆盖停用时无映射的系统

  it('6 开户时 umami 外部已建对象但报错没留映射，停用照常覆盖 umami；恢复必须也对 umami 调外部恢复：updatedSystems 含全部 9 个、completed:true；重放不再调外部、审计 1 条；别的租户不受影响', async () => {
    const tid = TEN(6)
    const other = TEN(7)
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      await orig(a, k)
      throw new Error('模拟 umami 响应超时')
    })
    const p = await provision(tid, req(10), 'r6-p')
    vi.restoreAllMocks()
    expect(p.completed).toBe(false)
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
    expect((await provision(other, req(11), 'r6-po')).completed).toBe(true)
    expect((await transition(other, req(12), 'SUSPEND', 'r6-so')).completed).toBe(true)

    const suspendSpies = spyAll('suspendTenant')
    const s = await transition(tid, req(13), 'SUSPEND', 'r6-s')
    expect(s.completed).toBe(true)
    expect(callsBy(suspendSpies)).toEqual(allCount(1))
    vi.restoreAllMocks()

    const resumeSpies = spyAll('provisionTenant')
    const r = await transition(tid, req(14), 'RESUME', 'r6-r')
    expect(r.failedSystems).toEqual([])
    expect(r.completed).toBe(true)
    expect([...r.updatedSystems].sort()).toEqual(ALL_SYSTEMS)
    expect(callsBy(resumeSpies)).toEqual(allCount(1))
    expect(resumeSpies.find(([k]) => k === 'umami')?.[1].mock.calls.map((c) => c[0])).toEqual([tid])
    expect((await steps(tid, 'RESUME')).find((x) => x.system === 'umami')?.status).toBe('SUCCEEDED')
    expect(await mappingStatuses(tid)).toEqual(Object.fromEntries(ALL_SYSTEMS.filter((k) => k !== 'umami').map((k) => [k, 'ACTIVE'])))
    expect(await auditCount(tid, 'j5.tenant.resumed')).toBe(1)

    for (let i = 0; i < 2; i++) {
      const again = await transition(tid, req(14), 'RESUME', `r6-r-replay-${i}`)
      expect(again.completed).toBe(true)
      expect([...again.updatedSystems].sort()).toEqual(ALL_SYSTEMS)
    }
    expect(callsBy(resumeSpies)).toEqual(allCount(1))
    expect(await auditCount(tid, 'j5.tenant.resumed')).toBe(1)
    // 跨租户：乙仍停用，恢复没有以乙调外部
    expect(await mappingStatuses(other)).toEqual(allStatus('SUSPENDED'))
    for (const [, spy] of resumeSpies) expect(spy.mock.calls.every((c) => c[0] === tid)).toBe(true)
  })

  // ================================================================ 7. 审计去重不可伪造

  it('7a 商户预先伪造 j5.tenant.provisioned（相同 requestId、actor_type SYSTEM）：平台开户仍写自己的成功审计 1 条，重放仍 1 条', async () => {
    const tid = TEN(8)
    await forgeAudit(8, tid, 'j5.tenant.provisioned', req(20))
    const p = await provision(tid, req(20), 'r7a-p')
    expect(p.completed).toBe(true)
    expect(await platformAuditCount(tid, 'j5.tenant.provisioned', req(20))).toBe(1)
    for (let i = 0; i < 2; i++) expect((await provision(tid, req(20), `r7a-replay-${i}`)).completed).toBe(true)
    expect(await platformAuditCount(tid, 'j5.tenant.provisioned', req(20))).toBe(1)
  })

  it('7b 商户伪造 j5.tenant.deleted（预知删除 requestId）：不构成墓碑（开户照常）；随后真实删除仍写平台删除审计 1 条，重放仍 1 条', async () => {
    const tid = TEN(9)
    await forgeAudit(9, tid, 'j5.tenant.deleted', req(31))
    const p = await provision(tid, req(30), 'r7b-p')
    expect(p.completed).toBe(true)
    const d = await del(tid, req(31), 'r7b-d')
    expect(d.completed).toBe(true)
    expect(await platformAuditCount(tid, 'j5.tenant.deleted', req(31))).toBe(1)
    for (let i = 0; i < 2; i++) expect((await del(tid, req(31), `r7b-replay-${i}`)).completed).toBe(true)
    expect(await platformAuditCount(tid, 'j5.tenant.deleted', req(31))).toBe(1)
  })

  it('7c 商户伪造 j5.tenant.suspended：平台停用仍写自己的审计 1 条；商户不能为别的租户插入审计（RLS 拒绝）', async () => {
    const tid = TEN(10)
    const other = TEN(11)
    expect((await provision(tid, req(40), 'r7c-p')).completed).toBe(true)
    await forgeAudit(10, tid, 'j5.tenant.suspended', req(41))
    expect((await transition(tid, req(41), 'SUSPEND', 'r7c-s')).completed).toBe(true)
    expect(await platformAuditCount(tid, 'j5.tenant.suspended', req(41))).toBe(1)
    await expect(forgeAudit(10, other, 'j5.tenant.deleted', req(42))).rejects.toThrow()
    expect(await auditCount(other, 'j5.tenant.deleted')).toBe(0)
  })

  // ================================================================ 8. 放弃卡住的 RUNNING 步骤

  it('8 umami 开户崩溃残留 RUNNING 后被退出（RETIRED）：租约内放弃被拒 invalid_state；空理由 invalid_input；跨租户 not_found 且不动对方；过期后放弃成功（FAILED、审计 1 条），重放幂等；同号重跑开户 completed:true', async () => {
    const tid = TEN(12)
    const other = TEN(13)
    await crashProvisionAtUmami(tid, req(50), 'r8-crash')
    await crashProvisionAtUmami(other, req(51), 'r8-crash-o')
    await setComp('umami', 'RETIRED')
    const r0 = await provision(tid, req(50), 'r8-rerun-0')
    expect(r0.completed).toBe(false)

    // 租约内：拒绝
    const inLease = await settle(abandon(P, { tenantId: tid, requestId: req(50), system: 'umami', reason: '系统已退出，残留步骤收尾' }))
    expect(describeOutcome(inLease)).toBe('AppError:invalid_state')
    expect((await steps(tid, 'PROVISION')).find((x) => x.system === 'umami')?.status).toBe('RUNNING')

    await ageRunning(tid, 'PROVISION', 16)
    await ageRunning(other, 'PROVISION', 16)

    const noReason = await settle(abandon(P, { tenantId: tid, requestId: req(50), system: 'umami', reason: '   ' }))
    expect(describeOutcome(noReason)).toBe('AppError:invalid_input')

    // 跨租户：拿甲的 tenantId 去放弃乙的请求 → not_found；乙的步骤原样、两边都没有放弃审计
    const cross = await settle(abandon(P, { tenantId: tid, requestId: req(51), system: 'umami', reason: '越权尝试' }))
    expect(describeOutcome(cross)).toBe('AppError:not_found')
    expect((await steps(other, 'PROVISION')).find((x) => x.system === 'umami')?.status).toBe('RUNNING')
    expect(await auditCount(tid, 'j5.step.abandoned')).toBe(0)
    expect(await auditCount(other, 'j5.step.abandoned')).toBe(0)

    // 已成功的步骤不能放弃；不存在的步骤 not_found
    expect(describeOutcome(await settle(abandon(P, { tenantId: tid, requestId: req(50), system: 'logto', reason: '误操作' })))).toBe('AppError:invalid_state')
    expect(describeOutcome(await settle(abandon(P, { tenantId: tid, requestId: req(59), system: 'umami', reason: '不存在' })))).toBe('AppError:not_found')

    const ok = await abandon(P, { tenantId: tid, requestId: req(50), system: 'umami', reason: '系统已退出，残留步骤收尾' })
    const umamiStep = (await steps(tid, 'PROVISION')).find((x) => x.system === 'umami')
    expect(ok).toMatchObject({ runId: umamiStep?.id, status: 'FAILED', changed: true })
    expect(umamiStep?.status).toBe('FAILED')
    expect(umamiStep?.last_error ?? '').toContain('系统已退出，残留步骤收尾')
    const audits = await t.db.asPlatform(P, (tx) =>
      tx.query<{ actor_type: string; staff_id: string; target_type: string; target_id: string; metadata: Record<string, unknown> }>(
        `SELECT actor_type, staff_id, target_type, target_id, metadata FROM audit_log WHERE tenant_id = $1 AND action = 'j5.step.abandoned'`,
        [tid],
      ),
    )
    expect(audits.rows).toHaveLength(1)
    expect(audits.rows[0]).toMatchObject({ actor_type: 'STAFF', staff_id: STAFF, target_type: 'provision_run', target_id: umamiStep?.id })
    expect(audits.rows[0]?.metadata).toMatchObject({ requestId: req(50), system: 'umami', action: 'PROVISION', reason: '系统已退出，残留步骤收尾' })

    // 重放多次只生效一次
    for (let i = 0; i < 2; i++) {
      const again = await abandon(P, { tenantId: tid, requestId: req(50), system: 'umami', reason: '系统已退出，残留步骤收尾' })
      expect(again).toMatchObject({ runId: umamiStep?.id, status: 'FAILED', changed: false })
    }
    expect(await auditCount(tid, 'j5.step.abandoned')).toBe(1)
    // 乙仍未被动过
    expect((await steps(other, 'PROVISION')).find((x) => x.system === 'umami')?.status).toBe('RUNNING')

    // 收尾：同号重跑开户完成，开户审计只 1 条
    const spies = spyAll('provisionTenant')
    const done = await provision(tid, req(50), 'r8-rerun-1')
    expect(done.completed).toBe(true)
    expect(callsBy(spies)).toEqual(allCount(0))
    expect((await provision(tid, req(50), 'r8-rerun-2')).completed).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })
})
