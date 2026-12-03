// FIX-M-J5 第二轮独立验收测试（非实现方编写，J2-03）：对应修复后独立安全审查的 C1（中）、C2（中）、C4（低）、C6（低）、C7（低）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定：
// - C1/C4：provisionTenantSystems / transitionTenantSystems / deleteTenantSystems 对入参 tenantId、requestId 统一规范化为小写（可先 trim），
//   之后所有外部适配器调用（provisionTenant / suspendTenant / purgeTenantData / hasAnyTenantData）只收小写 tenantId；
//   审计 metadata.requestId 也按小写写入，大小写不同的同一 requestId 视为同一请求（成功审计只写一次）。
// - C2：删除进行中（该租户存在未完成的 DELETE 编排步骤）时，开户（PROVISION）与恢复（RESUME）必须被拒，
//   抛 AppError，code 为 'invalid_state'（首选；状态不允许）或 'idempotency_conflict'，且不调用外部适配器。
//   不论用哪种办法，删除结果都必须满足不变量：completed:true 时 9 个系统 hasAnyTenantData 全为 false，且该租户全部映射为 DELETED。
//   若并发导致本次删除报告 completed:false，用同一 requestId 重跑删除必须收敛到满足上述不变量的 completed:true。
// - C6：停用（SUSPEND）遍历全部受管系统，不只看已有映射；外部已建出对象却没留映射的系统也要调用 suspendTenant。
// - C7：recordQuarterlyReview 传入早于该组件现有 last_reviewed_at 的时间时，lastReviewedAt 不得倒退（取较大值）；
//   组件从未复查或旧值更早时，传入较早时间仍照常写入（已锁定的 m-j5-db-governance.test.ts 依赖此行为）。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c7${String(n).padStart(6, '0')}-0000-4000-8000-0000000000cd`
const STAFF = 'e7800000-2222-4000-8000-000000000009'
const req = (n: number) => `a7800000-3333-4000-8000-0000000000${String(n).padStart(2, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5 第二轮独立验收核验' }
const ACCEPTED_CONFLICT_CODES = ['invalid_state', 'idempotency_conflict']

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

describe('FIX-M-J5 第二轮：标识规范化、删除与开户并发、停用遍历、复查时间不倒退（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })

  // 删除结果不变量：completed:true 则外部全空、映射全 DELETED
  const expectDeleteInvariant = async (tenantId: string, completed: boolean) => {
    if (completed) {
      expect(await presence(tenantId)).toEqual(noData())
      expect((await liveMappings(tenantId)).map((m) => `${m.system}:${m.status}`)).toEqual([])
    }
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 12 }, (_, i) => `('${TEN(i + 1)}','fixj5r2-${i + 1}','FixJ5 R2 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5r2-staff@platform.example','运维',now());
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

  // ---------------------------------------------------------------- C1 tenantId 大小写

  it('C1 小写开户后用大写 tenantId 删除：按小写查 9 个系统全无数据、映射全 DELETED，外部 purge 只收小写', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1), 'c1-p')).completed).toBe(true)
    expect(Object.values(await presence(tid)).every(Boolean)).toBe(true)

    const purgeSpies = SYSTEM_ADAPTERS.map(([, pick]) => vi.spyOn(pick(suite), 'purgeTenantData'))
    const d = await del(tid.toUpperCase(), req(2), 'c1-d')
    expect(d.completed).toBe(true)
    for (const spy of purgeSpies) {
      expect(spy.mock.calls.length).toBeGreaterThan(0)
      for (const call of spy.mock.calls) expect(call[0]).toBe(tid)
    }
    expect(await presence(tid)).toEqual(noData())
    expect(await liveMappings(tid)).toEqual([])
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  it('C1 大写 tenantId 停用：9 个系统的 suspendTenant 都以小写 tenantId 被调用，从不收到大写', async () => {
    const tid = TEN(2)
    expect((await provision(tid, req(3), 'c1s-p')).completed).toBe(true)
    const suspendSpies = SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), 'suspendTenant')] as const)

    const s = await gov.transitionTenantSystems(
      { workflowKey: 'j5.tenant.transition', runId: 'c1s-s' },
      { tenantId: tid.toUpperCase(), requestId: req(4), action: 'SUSPEND', reason: '欠费冻结' },
    )
    expect(s.completed).toBe(true)
    expect(s.failedSystems).toEqual([])
    for (const [key, spy] of suspendSpies) {
      expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: [tid] })
    }
    const maps = await gov.listTenantMappings(P, tid)
    expect(maps.map((m) => m.status).sort()).toEqual(ALL_SYSTEMS.map(() => 'SUSPENDED'))
  })

  it('C1 小写开户后大写 tenantId 再开户：不以大写 id 调外部 provisionTenant，每个系统仍只有一条有效映射', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(5), 'c1p-p1')).completed).toBe(true)
    const before = await liveMappings(tid)
    const provSpies = SYSTEM_ADAPTERS.map(([, pick]) => vi.spyOn(pick(suite), 'provisionTenant'))

    const r = await provision(tid.toUpperCase(), req(6), 'c1p-p2')
    expect(r.completed).toBe(true)
    for (const spy of provSpies) {
      for (const call of spy.mock.calls) expect(call[0]).toBe(tid)
    }
    // 外部不得出现以大写 id 建出的第二个对象
    expect(await presence(tid.toUpperCase())).toEqual(noData())
    const after = await liveMappings(tid)
    expect(after.length).toBe(ALL_SYSTEMS.length)
    expect(after.map((m) => `${m.system}:${m.externalId}`).sort()).toEqual(before.map((m) => `${m.system}:${m.externalId}`).sort())
  })

  // ---------------------------------------------------------------- C4 requestId 大小写重放

  it('C4 同租户先小写后大写 requestId 重放开户：j5.tenant.provisioned 审计只有 1 条，且不再调外部', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(7), 'c4-p1')).completed).toBe(true)
    const provSpies = SYSTEM_ADAPTERS.map(([, pick]) => vi.spyOn(pick(suite), 'provisionTenant'))
    expect((await provision(tid, req(7).toUpperCase(), 'c4-p2')).completed).toBe(true)
    expect((await provision(tid, req(7), 'c4-p3')).completed).toBe(true)
    expect(provSpies.reduce((n, s) => n + s.mock.calls.length, 0)).toBe(0)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)
  })

  it('C4 同租户先大写后小写 requestId 重放删除：j5.tenant.deleted 审计只有 1 条', async () => {
    const tid = TEN(5)
    expect((await provision(tid, req(8), 'c4d-p')).completed).toBe(true)
    expect((await del(tid, req(9).toUpperCase(), 'c4d-d1')).completed).toBe(true)
    expect((await del(tid, req(9), 'c4d-d2')).completed).toBe(true)
    expect((await del(tid, req(9).toUpperCase(), 'c4d-d3')).completed).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  // ---------------------------------------------------------------- C2 删除与开户并发

  // 在第 triggerAt 次外部 purge 调用之前插入一次并发动作（不依赖系统遍历顺序）
  const injectDuringPurge = (triggerAt: number, concurrent: () => Promise<unknown>) => {
    let calls = 0
    const outcome: { ran: boolean; error: unknown } = { ran: false, error: undefined }
    for (const [, pick] of SYSTEM_ADAPTERS) {
      const adapter = pick(suite)
      const orig = adapter.purgeTenantData.bind(adapter)
      vi.spyOn(adapter, 'purgeTenantData').mockImplementation(async (x: string) => {
        calls += 1
        if (calls === triggerAt) {
          outcome.ran = true
          try {
            await concurrent()
          } catch (err) {
            outcome.error = err
          }
        }
        return orig(x)
      })
    }
    return outcome
  }
  const expectRejectedWithAcceptedCode = (error: unknown) => {
    if (error === undefined) return
    expect(ACCEPTED_CONFLICT_CODES).toContain((error as { code?: unknown }).code)
  }
  // 并发结束后：本次结果满足不变量；未完成则同号重跑必须收敛到 completed:true 且满足不变量
  const expectConverges = async (tid: string, requestId: string, first: { completed: boolean }) => {
    await expectDeleteInvariant(tid, first.completed)
    vi.restoreAllMocks()
    if (!first.completed) {
      const again = await del(tid, requestId, 'c2-rerun')
      expect(again.completed).toBe(true)
      await expectDeleteInvariant(tid, true)
    }
  }

  it('C2/P3b 未开户租户删除时，第一个系统 purge 期间插入一次开户：不得出现 completed:true 但映射 ACTIVE', async () => {
    const tid = TEN(6)
    const outcome = injectDuringPurge(1, () => provision(tid, req(10), 'c2b-prov'))
    const d = await del(tid, req(11), 'c2b-del')
    expect(outcome.ran).toBe(true)
    expectRejectedWithAcceptedCode(outcome.error)
    await expectConverges(tid, req(11), d)
  })

  it('C2/P3 已开户租户删除时，最后一个系统 purge 期间插入一次开户：不得出现 completed:true 但外部仍有数据', async () => {
    const tid = TEN(7)
    expect((await provision(tid, req(12), 'c2-p')).completed).toBe(true)
    const outcome = injectDuringPurge(ALL_SYSTEMS.length, () => provision(tid, req(13), 'c2-prov'))
    const d = await del(tid, req(14), 'c2-del')
    expect(outcome.ran).toBe(true)
    expectRejectedWithAcceptedCode(outcome.error)
    await expectConverges(tid, req(14), d)
  })

  it('C2 删除进行中插入开户：开户被拒时 code 为 invalid_state 或 idempotency_conflict，且拒绝时不调外部 provisionTenant', async () => {
    const tid = TEN(8)
    expect((await provision(tid, req(15), 'c2r-p')).completed).toBe(true)
    let provCallsDuring = -1
    const provSpies = SYSTEM_ADAPTERS.map(([, pick]) => vi.spyOn(pick(suite), 'provisionTenant'))
    const outcome = injectDuringPurge(5, async () => {
      const before = provSpies.reduce((n, s) => n + s.mock.calls.length, 0)
      try {
        await provision(tid, req(16), 'c2r-prov')
      } finally {
        provCallsDuring = provSpies.reduce((n, s) => n + s.mock.calls.length, 0) - before
      }
    })
    const d = await del(tid, req(17), 'c2r-del')
    expect(outcome.ran).toBe(true)
    if (outcome.error !== undefined) {
      expectRejectedWithAcceptedCode(outcome.error)
      expect(provCallsDuring).toBe(0)
    }
    await expectConverges(tid, req(17), d)
  })

  it('C2 已停用租户删除时中途插入恢复（RESUME）：删除结果仍满足不变量', async () => {
    const tid = TEN(9)
    expect((await provision(tid, req(18), 'c2s-p')).completed).toBe(true)
    expect(
      (
        await gov.transitionTenantSystems(
          { workflowKey: 'j5.tenant.transition', runId: 'c2s-s' },
          { tenantId: tid, requestId: req(19), action: 'SUSPEND', reason: '欠费冻结' },
        )
      ).completed,
    ).toBe(true)
    const outcome = injectDuringPurge(5, () =>
      gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId: 'c2s-r' }, { tenantId: tid, requestId: req(20), action: 'RESUME' }),
    )
    const d = await del(tid, req(21), 'c2s-del')
    expect(outcome.ran).toBe(true)
    expectRejectedWithAcceptedCode(outcome.error)
    await expectConverges(tid, req(21), d)
  })

  // ---------------------------------------------------------------- C6 停用遍历全部受管系统

  it('C6 开户时 umami 外部已建对象但调用抛错没留映射：随后停用也必须对 umami 调用 suspendTenant', async () => {
    const tid = TEN(10)
    const analytics = suite.analytics
    const orig = analytics.provisionTenant.bind(analytics)
    vi.spyOn(analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      await orig(a, k)
      throw new Error('模拟 umami 响应超时')
    })
    const p = await provision(tid, req(22), 'c6-p')
    expect(p.completed).toBe(false)
    expect(p.steps.find((s) => s.system === 'umami')?.status).toBe('FAILED')
    expect(await analytics.hasAnyTenantData(tid)).toBe(true)
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
    vi.restoreAllMocks()

    const suspendSpy = vi.spyOn(analytics, 'suspendTenant')
    const s = await gov.transitionTenantSystems(
      { workflowKey: 'j5.tenant.transition', runId: 'c6-s' },
      { tenantId: tid, requestId: req(23), action: 'SUSPEND', reason: '风控冻结' },
    )
    expect(suspendSpy.mock.calls.map((c) => c[0])).toEqual([tid])
    expect(s.failedSystems).not.toContain('umami')
    expect(s.completed).toBe(true)
  })

  // ---------------------------------------------------------------- C7 复查时间不倒退

  it('C7 recordQuarterlyReview 传入早于现有复查时间的值：lastReviewedAt 不倒退，组件不重新进入到期名单', async () => {
    const fresh = await gov.recordQuarterlyReview(P, { componentKey: 'novu', reviewNote: '2026Q4 复查通过', reviewedAt: new Date() })
    const back = await gov.recordQuarterlyReview(P, {
      componentKey: 'novu',
      reviewNote: '回填历史记录',
      reviewedAt: new Date('1970-01-01T00:00:00Z'),
    })
    expect(back.lastReviewedAt.getTime()).toBeGreaterThanOrEqual(fresh.lastReviewedAt.getTime())
    expect((await gov.listComponentsDueForReview(P, 90)).some((c) => c.key === 'novu')).toBe(false)
  })

  it('C7 组件从未复查时传入较早时间仍照常写入并进入到期名单，之后更新的复查时间照常前移', async () => {
    const stale = new Date(Date.now() - 105 * 24 * 60 * 60 * 1000)
    const first = await gov.recordQuarterlyReview(P, { componentKey: 'umami', reviewNote: '历史季度复查基线', reviewedAt: stale })
    expect(Math.abs(first.lastReviewedAt.getTime() - stale.getTime())).toBeLessThan(1000)
    expect((await gov.listComponentsDueForReview(P, 90)).some((c) => c.key === 'umami')).toBe(true)
    const next = await gov.recordQuarterlyReview(P, { componentKey: 'umami', reviewNote: '2026Q4 复查通过', reviewedAt: new Date() })
    expect(next.lastReviewedAt.getTime()).toBeGreaterThan(first.lastReviewedAt.getTime())
    expect((await gov.listComponentsDueForReview(P, 90)).some((c) => c.key === 'umami')).toBe(false)
  })
})
