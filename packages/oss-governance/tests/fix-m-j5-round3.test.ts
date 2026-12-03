// FIX-M-J5 第三轮独立验收测试（非实现方编写，J2-03）：对应第二轮修复后安全复核的 R1（中）、R2（低-中，回归）、R4（低）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变）：
// - R1a：deleteTenantSystems 起步时，若该租户存在未到终态（RUNNING / PENDING，即非 SUCCEEDED / FAILED）的 PROVISION 或 RESUME 步骤，
//   删除被拒：抛 AppError，code 'invalid_state'；不调用任何外部 purgeTenantData，不写 j5.tenant.deleted，
//   也不留下会挡住那次进行中开户/恢复的未完成 DELETE 步骤（进行中的开户/恢复随后应能正常完成）。
//   拒绝只按本租户判断：别的租户有进行中的开户，不影响本租户删除。
// - R1b：某租户删除已报告 completed:true 后（墓碑），该租户的开户（PROVISION）与恢复（RESUME）不论用新 requestId 还是旧 requestId 重放，
//   一律抛 AppError code 'invalid_state'，不调用外部适配器，不新增映射、不留未删映射；同一删除 requestId 重放仍返回 completed:true，删除审计只写一次。
//   墓碑只作用于本租户，别的租户照常开户。
// - R1c：任何交错下，只要删除报告 completed:true，最终 9 个系统 hasAnyTenantData 全为 false，且该租户没有非 DELETED 映射。
// - R2：停用（SUSPEND）遍历全部受管系统时，某系统组件状态不允许编排（如被改回 CANDIDATE，数据库触发器抛 P0001），
//   停用不得抛出原始错误：该系统进 failedSystems，completed:false，其余系统照常调用 suspendTenant 且映射置 SUSPENDED。
//   组件恢复 ADOPTED 后用同一 requestId 重跑，只补做失败系统，completed:true，j5.tenant.suspended 审计只写一次。
// - R4：库里已有的未来 last_reviewed_at（修复前写入，如 2099 年）在下一次 recordQuarterlyReview 后必须被纠正为不晚于数据库 now()。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c8${String(n).padStart(6, '0')}-0000-4000-8000-0000000000ce`
const STAFF = 'e8800000-2222-4000-8000-000000000009'
const req = (n: number) => `a8800000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5 第三轮独立验收核验' }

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

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('FIX-M-J5 第三轮：删除与进行中开户互斥、删除墓碑、停用遇不可编排系统、旧未来复查时间纠正（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const allData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, true]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const mappingCount = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).length
  const provision = (tenantId: string, requestId: string, runId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const suspend = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '欠费冻结' })
  const resume = (tenantId: string, requestId: string, runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'RESUME' })
  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)

  const expectDeleteInvariant = async (tenantId: string) => {
    expect(await presence(tenantId)).toEqual(noData())
    expect((await liveMappings(tenantId)).map((m) => `${m.system}:${m.status}`)).toEqual([])
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 30 }, (_, i) => `('${TEN(i + 1)}','fixj5r3-${i + 1}','FixJ5 R3 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5r3-staff@platform.example','运维',now());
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

  // ---------------------------------------------------------------- R1a 删除起步遇进行中的开户/恢复

  it('R1a 开户的外部调用进行中（chatwoot provisionTenant 内）发起整次删除：删除抛 invalid_state、不调任何 purge、不写删除审计；开户随后正常完成', async () => {
    const tid = TEN(1)
    const orig = suite.inbox.provisionTenant.bind(suite.inbox)
    const purgeSpies = spyAll('purgeTenantData')
    let delError: unknown = 'not-run'
    let delCompleted: boolean | undefined
    vi.spyOn(suite.inbox, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      try {
        delCompleted = (await del(tid, req(1), 'r1a-del')).completed
        delError = undefined
      } catch (err) {
        delError = err
      }
      return orig(a, k)
    })
    const p = await provision(tid, req(2), 'r1a-prov')

    expect(delCompleted).toBeUndefined()
    expect(delError).toMatchObject({ code: 'invalid_state' })
    expect(totalCalls(purgeSpies)).toBe(0)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
    // 被拒的删除不得留下挡住开户的未完成 DELETE 步骤：开户应完整完成
    expect(p.completed).toBe(true)
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
    expect(await presence(tid)).toEqual(allData())
  })

  it('R1a 开户外部调用挂起期间从外部发起删除：删除抛 invalid_state 且不调 purge；放行后开户完成，再用同一删除 requestId 删除才真正清空', async () => {
    const tid = TEN(2)
    const entered = deferred()
    const release = deferred()
    const orig = suite.payment.provisionTenant.bind(suite.payment)
    vi.spyOn(suite.payment, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      entered.resolve()
      await release.promise
      return orig(a, k)
    })
    const provP = provision(tid, req(3), 'r1a2-prov')
    await entered.promise

    const purgeSpies = spyAll('purgeTenantData')
    for (let i = 0; i < 2; i++) {
      await expect(del(tid, req(4), `r1a2-del-bad-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })
    }
    expect(totalCalls(purgeSpies)).toBe(0)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)

    release.resolve()
    const p = await provP
    expect(p.completed).toBe(true)
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
    vi.restoreAllMocks()

    const d = await del(tid, req(4), 'r1a2-del')
    expect(d.completed).toBe(true)
    expect([...d.deletedSystems.map((s) => s.system)].sort()).toEqual(ALL_SYSTEMS)
    await expectDeleteInvariant(tid)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  it('R1a 恢复（RESUME）的外部调用进行中发起删除：删除抛 invalid_state、不调 purge；恢复随后完成', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(5), 'r1ar-p')).completed).toBe(true)
    expect((await suspend(tid, req(6), 'r1ar-s')).completed).toBe(true)

    const orig = suite.inbox.provisionTenant.bind(suite.inbox)
    const purgeSpies = spyAll('purgeTenantData')
    let delError: unknown = 'not-run'
    vi.spyOn(suite.inbox, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      try {
        await del(tid, req(7), 'r1ar-del')
        delError = undefined
      } catch (err) {
        delError = err
      }
      return orig(a, k)
    })
    const r = await resume(tid, req(8), 'r1ar-r').catch((err: unknown) => err)

    expect(delError).toMatchObject({ code: 'invalid_state' })
    expect(totalCalls(purgeSpies)).toBe(0)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
    expect(r).toMatchObject({ completed: true })
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
  })

  it('R1a 跨租户：乙租户开户外部调用进行中，甲租户删除不受影响，照常 completed:true 并清空；乙开户照常完成', async () => {
    const tA = TEN(4)
    const tB = TEN(5)
    expect((await provision(tA, req(9), 'r1ax-pa')).completed).toBe(true)
    const orig = suite.inbox.provisionTenant.bind(suite.inbox)
    let dA: Awaited<ReturnType<typeof del>> | undefined
    let dErr: unknown
    vi.spyOn(suite.inbox, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      try {
        dA = await del(tA, req(10), 'r1ax-da')
      } catch (err) {
        dErr = err
      }
      return orig(a, k)
    })
    const pB = await provision(tB, req(11), 'r1ax-pb')

    expect(dErr).toBeUndefined()
    expect(dA?.completed).toBe(true)
    await expectDeleteInvariant(tA)
    expect(pB.completed).toBe(true)
    expect(await mappingStatuses(tB)).toEqual(allStatus('ACTIVE'))
    expect(await presence(tB)).toEqual(allData())
  })

  // ---------------------------------------------------------------- R1c 交错扫描：删除插在开户第 k 个系统的外部调用里

  for (let k = 1; k <= ALL_SYSTEMS.length; k++) {
    it(`R1c 删除插在开户第 ${k} 个外部 provisionTenant 调用内：删除必须抛 invalid_state；若竟报告 completed:true，最终外部必须全空、无未删映射`, async () => {
      const tid = TEN(5 + k)
      let calls = 0
      let delCompleted: boolean | undefined
      let delError: unknown = 'not-run'
      for (const [, pick] of SYSTEM_ADAPTERS) {
        const adapter = pick(suite)
        const orig = adapter.provisionTenant.bind(adapter)
        vi.spyOn(adapter, 'provisionTenant').mockImplementation(async (a: string, key: string) => {
          calls += 1
          if (calls === k) {
            try {
              delCompleted = (await del(tid, req(100 + k), `r1c-del-${k}`)).completed
              delError = undefined
            } catch (err) {
              delError = err
            }
          }
          return orig(a, key)
        })
      }
      await provision(tid, req(200 + k), `r1c-prov-${k}`).catch(() => undefined)
      expect(calls).toBeGreaterThanOrEqual(k)

      if (delCompleted === true) {
        // 不变量：删除报告完成，开户之后外部也不得有数据或有效映射
        await expectDeleteInvariant(tid)
      }
      expect(delError).toMatchObject({ code: 'invalid_state' })
      expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)
    })
  }

  // ---------------------------------------------------------------- R1b 删除完成后的墓碑

  it('R1b 删除完成后再开户：新 requestId 与旧开户 requestId 重放都抛 invalid_state，不调外部 provisionTenant，不新增映射，外部仍全空', async () => {
    const tid = TEN(20)
    expect((await provision(tid, req(20), 'r1b-p')).completed).toBe(true)
    const d = await del(tid, req(21), 'r1b-d')
    expect(d.completed).toBe(true)
    await expectDeleteInvariant(tid)
    const mapsBefore = await mappingCount(tid)

    const provSpies = spyAll('provisionTenant')
    for (const [i, r] of [req(22), req(20), req(22), req(23).toUpperCase()].entries()) {
      await expect(provision(tid, r, `r1b-reprov-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })
    }
    expect(totalCalls(provSpies)).toBe(0)
    expect(await mappingCount(tid)).toBe(mapsBefore)
    await expectDeleteInvariant(tid)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)

    // 同一删除 requestId 重放仍报告完成，删除审计只写一次
    for (let i = 0; i < 2; i++) expect((await del(tid, req(21), `r1b-d-replay-${i}`)).completed).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  it('R1b 删除完成后恢复（RESUME）：任何 requestId 都抛 invalid_state，不调外部适配器，映射仍全为 DELETED', async () => {
    const tid = TEN(21)
    expect((await provision(tid, req(24), 'r1br-p')).completed).toBe(true)
    expect((await suspend(tid, req(25), 'r1br-s')).completed).toBe(true)
    expect((await del(tid, req(26), 'r1br-d')).completed).toBe(true)

    const provSpies = spyAll('provisionTenant')
    for (const [i, r] of [req(27), req(27), req(28)].entries()) {
      await expect(resume(tid, r, `r1br-r-${i}`)).rejects.toMatchObject({ code: 'invalid_state' })
    }
    expect(totalCalls(provSpies)).toBe(0)
    await expectDeleteInvariant(tid)
    const all = await gov.listTenantMappings(P, tid)
    expect(all.length).toBe(ALL_SYSTEMS.length)
    expect(all.every((m) => m.status === 'DELETED')).toBe(true)
    expect(await auditCount(tid, 'j5.tenant.resumed')).toBe(0)
  })

  it('R1b 未开过户的租户删除完成后开户同样被拒（墓碑不依赖曾有映射）', async () => {
    const tid = TEN(22)
    expect((await del(tid, req(29), 'r1bn-d')).completed).toBe(true)
    const provSpies = spyAll('provisionTenant')
    await expect(provision(tid, req(30), 'r1bn-p')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(totalCalls(provSpies)).toBe(0)
    expect(await mappingCount(tid)).toBe(0)
    expect(await presence(tid)).toEqual(noData())
  })

  it('R1b 墓碑只作用于本租户：甲删除完成后，乙用新 requestId 开户照常 completed:true，甲仍被拒', async () => {
    const tA = TEN(23)
    const tB = TEN(24)
    expect((await provision(tA, req(31), 'r1bx-pa')).completed).toBe(true)
    expect((await del(tA, req(32), 'r1bx-da')).completed).toBe(true)

    const pB = await provision(tB, req(33), 'r1bx-pb')
    expect(pB.completed).toBe(true)
    expect(await mappingStatuses(tB)).toEqual(allStatus('ACTIVE'))
    await expect(provision(tA, req(34), 'r1bx-pa2')).rejects.toMatchObject({ code: 'invalid_state' })
    await expectDeleteInvariant(tA)
  })

  // ---------------------------------------------------------------- R2 停用遇不可编排的组件

  it('R2 停用时 novu 组件被改回 CANDIDATE：不抛原始错误，novu 进 failedSystems、completed:false，其余 8 个系统全部 suspendTenant 并置 SUSPENDED；恢复 ADOPTED 后同号重跑只补做 novu，审计只写一次', async () => {
    const tid = TEN(25)
    expect((await provision(tid, req(40), 'r2-p')).completed).toBe(true)
    await t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = 'CANDIDATE' WHERE key = 'novu'`))
    try {
      const suspendSpies = spyAll('suspendTenant')
      const s = await suspend(tid, req(41), 'r2-s1')
      expect(s.completed).toBe(false)
      expect(s.failedSystems).toEqual(['novu'])
      const others = ALL_SYSTEMS.filter((k) => k !== 'novu')
      expect([...s.updatedSystems].sort()).toEqual(others)
      for (const [key, spy] of suspendSpies) {
        if (key === 'novu') continue
        expect({ key, calls: spy.mock.calls.map((c) => c[0]) }).toEqual({ key, calls: [tid] })
      }
      const maps = await mappingStatuses(tid)
      for (const k of others) expect({ k, status: maps[k] }).toEqual({ k, status: 'SUSPENDED' })
      expect(maps.novu).toBe('ACTIVE')
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(0)
    } finally {
      await t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = 'ADOPTED' WHERE key = 'novu'`))
      vi.restoreAllMocks()
    }

    const suspendSpies = spyAll('suspendTenant')
    for (let i = 0; i < 2; i++) {
      const again = await suspend(tid, req(41), `r2-s-rerun-${i}`)
      expect(again.completed).toBe(true)
      expect(again.failedSystems).toEqual([])
    }
    for (const [key, spy] of suspendSpies) {
      expect({ key, calls: spy.mock.calls.length }).toEqual({ key, calls: key === 'novu' ? 1 : 0 })
    }
    expect(await mappingStatuses(tid)).toEqual(allStatus('SUSPENDED'))
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)
  })

  // ---------------------------------------------------------------- R4 旧的未来复查时间被纠正

  it('R4 库里已有 2099 年的 last_reviewed_at：下一次 recordQuarterlyReview（不传时间）后纠正为不晚于 now()，且不在到期名单', async () => {
    await t.db.asPlatform(P, (tx) =>
      tx.query(`UPDATE oss_component SET last_reviewed_at = '2099-01-01T00:00:00Z', review_note = '修复前写入的未来复查时间' WHERE key = 'langfuse'`),
    )
    const before = Date.now()
    const res = await gov.recordQuarterlyReview(P, { componentKey: 'langfuse', reviewNote: '2026Q4 复查通过，纠正旧数据' })
    const after = Date.now()
    expect(res.lastReviewedAt.getTime()).toBeLessThanOrEqual(after + 5 * 60_000)
    expect(res.lastReviewedAt.getTime()).toBeGreaterThanOrEqual(before - 5 * 60_000)
    const row = await t.db.asPlatform(P, (tx) =>
      tx.query<{ not_future: boolean }>(`SELECT last_reviewed_at <= now() AS not_future FROM oss_component WHERE key = 'langfuse'`),
    )
    expect(row.rows[0]).toEqual({ not_future: true })
    expect((await gov.listComponentsDueForReview(P, 90)).some((c) => c.key === 'langfuse')).toBe(false)
  })

  it('R4 库里已有 2099 年的 last_reviewed_at：下一次复查传当前时间或历史时间，库里都不再保留未来时间', async () => {
    await t.db.asPlatform(P, (tx) =>
      tx.query(
        `UPDATE oss_component SET last_reviewed_at = '2099-06-01T00:00:00Z', review_note = '修复前写入的未来复查时间' WHERE key IN ('litellm', 'hyperswitch')`,
      ),
    )
    const a = await gov.recordQuarterlyReview(P, { componentKey: 'litellm', reviewNote: '2026Q4 复查通过', reviewedAt: new Date() })
    const b = await gov.recordQuarterlyReview(P, {
      componentKey: 'hyperswitch',
      reviewNote: '回填历史复查',
      reviewedAt: new Date('2026-01-01T00:00:00Z'),
    })
    const limit = Date.now() + 5 * 60_000
    expect(a.lastReviewedAt.getTime()).toBeLessThanOrEqual(limit)
    expect(b.lastReviewedAt.getTime()).toBeLessThanOrEqual(limit)
    const rows = await t.db.asPlatform(P, (tx) =>
      tx.query<{ key: string; not_future: boolean }>(
        `SELECT key, last_reviewed_at <= now() AS not_future FROM oss_component WHERE key IN ('litellm', 'hyperswitch') ORDER BY key`,
      ),
    )
    expect(rows.rows).toEqual([
      { key: 'hyperswitch', not_future: true },
      { key: 'litellm', not_future: true },
    ])
  })
})
