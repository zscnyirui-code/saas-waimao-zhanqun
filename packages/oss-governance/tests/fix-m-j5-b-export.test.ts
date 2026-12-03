// FIX-M-J5-B 独立验收测试（非实现方编写，J2-03）：J5-09 导出——“逐个系统执行并留下记录；任何一个系统没做完，这次请求就不算完成”。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox（Hyperswitch），不是真实系统集成。
//
// 对实现者的接口约定（逐条断言）：
// PgOssGovernanceService.exportTenantSystems(sysCtx, { tenantId, requestId, requestedBy?, reason? })
//   => { completed, exportedSystems: { system, exportId, sha256, exportedCount, runId, records | null }[], failedSystems }
// - 遍历全部 9 个受管系统（没有映射的也做）；每个系统一行 provision_run（action 'EXPORT'，SUCCEEDED / FAILED）；
//   SUCCEEDED 行 external_ref = exportId，result 含 exportedCount / exportId / sha256，不含 records（台账里不放租户数据）
// - 任一系统失败：completed false、该系统进 failedSystems、其余照常留记录；同号重跑只重试失败的系统，
//   已成功的系统返回已记录的 exportId / sha256 / count、records 为 null，且不再调用适配器
// - completed true 时该 requestId 恰好一条审计 'j5.tenant.exported'（重放不重复）；未完成时没有
// - 同一 requestId 已用于别的租户或别的动作：AppError 'idempotency_conflict'
// - 已完成删除（墓碑）或删除进行中的租户：AppError 'invalid_state'，不写任何 EXPORT 行
// - 跨租户：导出 A 在任何系统里都不含 B 的记录；tenantId / requestId 大小写与首尾空白规范化
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `e5b${String(n).padStart(5, '0')}-0000-4000-8000-0000000000e5`
const STAFF = 'e5b00000-2222-4000-8000-000000000009'
const req = (n: number) => `a5b00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-B 导出独立验收核验' }
const HEX64 = /^[0-9a-f]{64}$/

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

interface ExportedSystem {
  system: string
  exportId: string
  sha256: string
  exportedCount: number
  runId: string
  records: readonly unknown[] | null
}
interface ExportReport {
  completed: boolean
  exportedSystems: readonly ExportedSystem[]
  failedSystems: readonly string[]
}
type ExportInput = { tenantId: string; requestId: string; requestedBy?: string | null; reason?: string | null }
type WithExportService = { exportTenantSystems(sysCtx: SystemCtx, input: ExportInput): Promise<ExportReport> }
type AdapterExport = (tenantId: string) => Promise<{ exportedCount: number; exportId: string; sha256: string; records: readonly unknown[] }>

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

describe('FIX-M-J5-B 导出：逐个系统执行、留记录、未全部完成不算完成（PGlite；builtin/sandbox 适配器）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const exportT = (input: ExportInput, runId: string) =>
    (gov as unknown as WithExportService).exportTenantSystems({ workflowKey: 'j5.tenant.export', runId }, input)
  const provision = (tenantId: string, requestId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId: `prov-${requestId}` }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId: `del-${requestId}` }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  // 业务数据：带可识别的标记串，便于检查跨租户与台账里是否混入租户数据
  const marker = (tenantId: string) => `buyer-marker-${tenantId}`
  const seedBusiness = async (tenantId: string) => {
    await suite.inbox.openConversation({ tenantId, channel: 'WEB', buyerHandle: marker(tenantId), idempotencyKey: `conv-${tenantId}` })
    await suite.analytics.recordPageView({
      tenantId,
      siteId: `site-${tenantId}`,
      pathname: '/products/valve',
      visitorDailyHash: `vh_${tenantId}`,
      countryCode: 'DE',
    })
  }
  const exportRows = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{
          system: string
          status: string
          request_id: string
          external_ref: string | null
          result: Record<string, unknown> | null
          last_error: string | null
          requested_by: string | null
        }>(
          `SELECT system, status, request_id, external_ref, result, last_error, requested_by
             FROM provision_run WHERE tenant_id = $1 AND action = 'EXPORT' ORDER BY system`,
          [tenantId],
        ),
      )
    ).rows
  const exportedAudits = async (tenantId: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM audit_log
            WHERE tenant_id = $1 AND action = 'j5.tenant.exported' AND ($2::text IS NULL OR metadata->>'requestId' = $2)`,
          [tenantId, requestId ?? null],
        ),
      )
    ).rows[0]?.c ?? -1
  const spyExports = () =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite) as unknown as { exportTenantData: AdapterExport }, 'exportTenantData')] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)
  const bySystem = (r: ExportReport) => Object.fromEntries(r.exportedSystems.map((e) => [e.system, e]))
  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const expectCode = async (p: Promise<unknown>, code: string) => {
    try {
      await p
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe(code)
      return
    }
    expect.fail(`应抛 AppError ${code}`)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 12 }, (_, i) => `('${TEN(i + 1)}','fixj5b-${i + 1}','FixJ5B ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5b-staff@platform.example','运维',now());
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

  it('完整导出：9 个系统各一行 EXPORT SUCCEEDED，external_ref=exportId，result 含 count/exportId/sha256 且不含 records 与租户数据；恰好一条审计；不删除任何数据', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1))).completed).toBe(true)
    await seedBusiness(tid)

    const r = await exportT({ tenantId: tid, requestId: req(2), requestedBy: STAFF, reason: '商户申请数据导出' }, 'x1')
    expect(r.completed).toBe(true)
    expect(r.failedSystems).toEqual([])
    expect(r.exportedSystems.map((e) => e.system).sort()).toEqual(ALL_SYSTEMS)
    for (const e of r.exportedSystems) {
      expect(e.sha256).toMatch(HEX64)
      expect(e.exportId.length).toBeGreaterThan(0)
      expect(e.records).not.toBeNull()
      expect(e.exportedCount).toBe(e.records?.length)
      expect(e.exportedCount).toBeGreaterThan(0) // 开户后每个系统至少有组织/映射对象
    }
    // 服务返回的就是适配器的导出：sha256 与直接调适配器一致
    for (const [key, pick] of SYSTEM_ADAPTERS) {
      const direct = await (pick(suite) as unknown as { exportTenantData: AdapterExport }).exportTenantData(tid)
      expect(bySystem(r)[key]?.sha256).toBe(direct.sha256)
      expect(bySystem(r)[key]?.exportedCount).toBe(direct.exportedCount)
    }
    expect(json(bySystem(r).chatwoot?.records)).toContain(marker(tid))

    const rows = await exportRows(tid)
    expect(rows.map((x) => x.system)).toEqual(ALL_SYSTEMS)
    for (const row of rows) {
      const e = bySystem(r)[row.system]
      expect(row.status).toBe('SUCCEEDED')
      expect(row.request_id).toBe(req(2))
      expect(row.requested_by).toBe(STAFF)
      expect(row.external_ref).toBe(e?.exportId)
      expect(row.result).toMatchObject({ exportedCount: e?.exportedCount, exportId: e?.exportId, sha256: e?.sha256 })
      expect(row.result).not.toHaveProperty('records')
      expect(json(row.result)).not.toContain(marker(tid))
    }
    // runId 对应台账行
    const ids = (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; system: string }>(`SELECT id, system FROM provision_run WHERE tenant_id = $1 AND action = 'EXPORT'`, [tid]),
      )
    ).rows
    for (const row of ids) expect(bySystem(r)[row.system]?.runId).toBe(row.id)

    expect(await exportedAudits(tid, req(2))).toBe(1)
    expect(await exportedAudits(tid)).toBe(1)
    expect(Object.values(await presence(tid)).every(Boolean)).toBe(true)
    expect((await gov.listTenantMappings(P, tid)).map((m) => m.status)).toEqual(ALL_SYSTEMS.map(() => 'ACTIVE'))
  })

  it('没有映射的系统也要导出：未开户、只在 chatwoot 有数据的租户，仍写 9 行 EXPORT，chatwoot 数量 > 0、其余为 0，completed true', async () => {
    const tid = TEN(2)
    await suite.inbox.openConversation({ tenantId: tid, channel: 'WEB', buyerHandle: marker(tid), idempotencyKey: `conv-orphan-${tid}` })
    expect(await gov.listTenantMappings(P, tid)).toHaveLength(0)

    const r = await exportT({ tenantId: tid, requestId: req(10) }, 'x2')
    expect(r.completed).toBe(true)
    expect(r.failedSystems).toEqual([])
    expect(r.exportedSystems.map((e) => e.system).sort()).toEqual(ALL_SYSTEMS)
    expect(bySystem(r).chatwoot?.exportedCount).toBeGreaterThan(0)
    for (const k of ALL_SYSTEMS.filter((x) => x !== 'chatwoot')) expect(bySystem(r)[k]?.exportedCount).toBe(0)
    const rows = await exportRows(tid)
    expect(rows.map((x) => [x.system, x.status])).toEqual(ALL_SYSTEMS.map((k) => [k, 'SUCCEEDED']))
    expect(await exportedAudits(tid, req(10))).toBe(1)
  })

  it('一个系统失败：completed false、只有该系统进 failedSystems、其余 8 个照常留 SUCCEEDED 记录、没有审计；同号重跑只重试失败的系统并完成；再重放不调适配器、审计仍只有一条', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(20))).completed).toBe(true)
    await seedBusiness(tid)

    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('模拟 umami 导出超时'))
    const r1 = await exportT({ tenantId: tid, requestId: req(21) }, 'x3-1')
    vi.restoreAllMocks()
    expect(r1.completed).toBe(false)
    expect(r1.failedSystems).toEqual(['umami'])
    expect(r1.exportedSystems.map((e) => e.system).sort()).toEqual(ALL_SYSTEMS.filter((k) => k !== 'umami'))
    const rows1 = await exportRows(tid)
    expect(rows1.map((x) => [x.system, x.status])).toEqual(ALL_SYSTEMS.map((k) => [k, k === 'umami' ? 'FAILED' : 'SUCCEEDED']))
    expect(rows1.find((x) => x.system === 'umami')?.last_error).toContain('模拟 umami 导出超时')
    expect(await exportedAudits(tid)).toBe(0)

    // 同号重跑：只调 umami，其余返回已记录的结果、records 为 null
    const spies = spyExports()
    const r2 = await exportT({ tenantId: tid, requestId: req(21) }, 'x3-2')
    for (const [key, spy] of spies) expect(spy).toHaveBeenCalledTimes(key === 'umami' ? 1 : 0)
    for (const [, spy] of spies) spy.mockRestore()
    expect(r2.completed).toBe(true)
    expect(r2.failedSystems).toEqual([])
    expect(r2.exportedSystems.map((e) => e.system).sort()).toEqual(ALL_SYSTEMS)
    const first = bySystem(r1)
    for (const e of r2.exportedSystems) {
      if (e.system === 'umami') {
        expect(e.records).not.toBeNull()
        expect(e.exportedCount).toBe(e.records?.length)
        expect(e.exportedCount).toBeGreaterThan(0)
        expect(e.sha256).toMatch(HEX64)
        continue
      }
      expect(e.records).toBeNull()
      expect(e.exportId).toBe(first[e.system]?.exportId)
      expect(e.sha256).toBe(first[e.system]?.sha256)
      expect(e.exportedCount).toBe(first[e.system]?.exportedCount)
      expect(e.runId).toBe(first[e.system]?.runId)
    }
    const rows2 = await exportRows(tid)
    expect(rows2).toHaveLength(9)
    expect(rows2.every((x) => x.status === 'SUCCEEDED')).toBe(true)
    expect(await exportedAudits(tid, req(21))).toBe(1)

    // 再重放两次：不调任何适配器、不加行、不加审计，全部 records 为 null
    for (let i = 0; i < 2; i++) {
      const again = spyExports()
      const r3 = await exportT({ tenantId: tid, requestId: req(21) }, `x3-3-${i}`)
      expect(totalCalls(again)).toBe(0)
      for (const [, spy] of again) spy.mockRestore()
      expect(r3.completed).toBe(true)
      expect(r3.exportedSystems).toHaveLength(9)
      expect(r3.exportedSystems.every((e) => e.records === null)).toBe(true)
      expect(bySystem(r3).umami?.sha256).toBe(bySystem(r2).umami?.sha256)
    }
    expect(await exportRows(tid)).toHaveLength(9)
    expect(await exportedAudits(tid)).toBe(1)
  })

  it('多个系统同时失败：failedSystems 全部列出、completed false、无审计；修好后重跑补齐', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(30))).completed).toBe(true)
    vi.spyOn(suite.payment as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('hyperswitch 503'))
    vi.spyOn(suite.auth as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('logto 502'))
    const r1 = await exportT({ tenantId: tid, requestId: req(31) }, 'x4-1')
    vi.restoreAllMocks()
    expect(r1.completed).toBe(false)
    expect([...r1.failedSystems].sort()).toEqual(['hyperswitch', 'logto'])
    expect(await exportedAudits(tid)).toBe(0)
    const r2 = await exportT({ tenantId: tid, requestId: req(31) }, 'x4-2')
    expect(r2.completed).toBe(true)
    expect(r2.failedSystems).toEqual([])
    expect(await exportedAudits(tid, req(31))).toBe(1)
  })

  it('requestId 已被别的租户用于导出：抛 idempotency_conflict，不调适配器、不写本租户 EXPORT 行、无审计', async () => {
    const owner = TEN(5)
    const intruder = TEN(6)
    expect((await provision(owner, req(40))).completed).toBe(true)
    expect((await provision(intruder, req(41))).completed).toBe(true)
    expect((await exportT({ tenantId: owner, requestId: req(42) }, 'x5-own')).completed).toBe(true)

    const spies = spyExports()
    for (let i = 0; i < 2; i++) await expectCode(exportT({ tenantId: intruder, requestId: req(42) }, `x5-bad-${i}`), 'idempotency_conflict')
    // 大小写/空白变体同样冲突
    await expectCode(exportT({ tenantId: intruder, requestId: ` ${req(42).toUpperCase()} ` }, 'x5-bad-upper'), 'idempotency_conflict')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await exportRows(intruder)).toEqual([])
    expect(await exportedAudits(intruder)).toBe(0)
  })

  it('requestId 已用于别的动作（本租户开户）：导出抛 idempotency_conflict，不写 EXPORT 行；导出用过的 requestId 也不能再拿去开户', async () => {
    const tid = TEN(7)
    expect((await provision(tid, req(50))).completed).toBe(true)
    const spies = spyExports()
    await expectCode(exportT({ tenantId: tid, requestId: req(50) }, 'x7-bad'), 'idempotency_conflict')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await exportRows(tid)).toEqual([])

    expect((await exportT({ tenantId: tid, requestId: req(51) }, 'x7-ok')).completed).toBe(true)
    await expectCode(provision(tid, req(51)), 'idempotency_conflict')
    expect(await exportRows(tid)).toHaveLength(9)
  })

  it('已完成删除（墓碑）的租户：导出抛 invalid_state，不调适配器、不写 EXPORT 行、无审计', async () => {
    const tid = TEN(8)
    expect((await provision(tid, req(60))).completed).toBe(true)
    expect((await del(tid, req(61))).completed).toBe(true)

    const spies = spyExports()
    await expectCode(exportT({ tenantId: tid, requestId: req(62) }, 'x8'), 'invalid_state')
    await expectCode(exportT({ tenantId: ` ${tid.toUpperCase()} `, requestId: req(63) }, 'x8-upper'), 'invalid_state')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await exportRows(tid)).toEqual([])
    expect(await exportedAudits(tid)).toBe(0)
  })

  it('删除进行中（DELETE 步骤未全部成功）的租户：导出抛 invalid_state，不写 EXPORT 行；之前未完成的导出同号重跑同样被拒', async () => {
    const tid = TEN(9)
    expect((await provision(tid, req(70))).completed).toBe(true)
    // 先发起一笔导出并让它半途失败，留着同号重跑
    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('umami 超时'))
    const half = await exportT({ tenantId: tid, requestId: req(71) }, 'x9-half')
    vi.restoreAllMocks()
    expect(half.completed).toBe(false)
    const rowsBefore = await exportRows(tid)

    vi.spyOn(suite.analytics, 'purgeTenantData').mockRejectedValueOnce(new Error('umami 清理失败'))
    const d = await del(tid, req(72))
    vi.restoreAllMocks()
    expect(d.completed).toBe(false)
    expect(d.failedSystems).toEqual(['umami'])

    const spies = spyExports()
    await expectCode(exportT({ tenantId: tid, requestId: req(73) }, 'x9-new'), 'invalid_state')
    await expectCode(exportT({ tenantId: tid, requestId: req(71) }, 'x9-rerun'), 'invalid_state')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    const rowsAfter = await exportRows(tid)
    expect(rowsAfter.map((x) => [x.system, x.status, x.request_id])).toEqual(rowsBefore.map((x) => [x.system, x.status, x.request_id]))
    expect(rowsAfter.some((x) => x.request_id === req(73))).toBe(false)
    expect(await exportedAudits(tid)).toBe(0)
  })

  it('跨租户：导出 A 的任何系统 records 都不含 B 的租户 id 或业务标记；A 的 EXPORT 行只属于 A', async () => {
    const a = TEN(10)
    const b = TEN(11)
    expect((await provision(a, req(80))).completed).toBe(true)
    expect((await provision(b, req(81))).completed).toBe(true)
    await seedBusiness(a)
    await seedBusiness(b)

    const ra = await exportT({ tenantId: a, requestId: req(82) }, 'x10-a')
    expect(ra.completed).toBe(true)
    for (const e of ra.exportedSystems) {
      const body = json(e.records)
      expect(body).not.toContain(b)
      expect(body).not.toContain(marker(b))
    }
    expect(json(bySystem(ra).chatwoot?.records)).toContain(marker(a))
    const rb = await exportT({ tenantId: b, requestId: req(83) }, 'x10-b')
    for (const e of rb.exportedSystems) expect(json(e.records)).not.toContain(a)
    // 两个租户数据不同，chatwoot 导出哈希不同
    expect(bySystem(ra).chatwoot?.sha256).not.toBe(bySystem(rb).chatwoot?.sha256)
    const rowsA = await t.db.asPlatform(P, (tx) => tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM provision_run WHERE request_id = $1`, [req(82)]))
    expect(rowsA.rows).toHaveLength(9)
    expect(rowsA.rows.every((x) => x.tenant_id === a)).toBe(true)
    expect(await exportedAudits(b, req(82))).toBe(0)
  })

  it('标识规范化：tenantId 与 requestId 大写加空白，与规范值等价——适配器收到规范化租户 id、数据能导出；变体重放视为同一请求，不重复调用、不加行、不加审计', async () => {
    const tid = TEN(12)
    expect((await provision(tid, req(90))).completed).toBe(true)
    await seedBusiness(tid)

    const spies = spyExports()
    const r1 = await exportT({ tenantId: `  ${tid.toUpperCase()}\t`, requestId: ` ${req(91).toUpperCase()} ` }, 'x12-1')
    for (const [, spy] of spies) {
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy.mock.calls[0]?.[0]).toBe(tid)
    }
    for (const [, s] of spies) s.mockRestore()
    expect(r1.completed).toBe(true)
    expect(bySystem(r1).chatwoot?.exportedCount).toBeGreaterThan(0)
    expect(json(bySystem(r1).chatwoot?.records)).toContain(marker(tid))
    const rows = await exportRows(tid)
    expect(rows).toHaveLength(9)
    expect(rows.every((x) => x.request_id === req(91))).toBe(true)

    const again = spyExports()
    const r2 = await exportT({ tenantId: tid, requestId: req(91) }, 'x12-2')
    const r3 = await exportT({ tenantId: tid.toUpperCase(), requestId: req(91).toUpperCase() }, 'x12-3')
    expect(totalCalls(again)).toBe(0)
    for (const [, s] of again) s.mockRestore()
    for (const r of [r2, r3]) {
      expect(r.completed).toBe(true)
      expect(r.exportedSystems.every((e) => e.records === null)).toBe(true)
      for (const e of r.exportedSystems) expect(e.sha256).toBe(bySystem(r1)[e.system]?.sha256)
    }
    expect(await exportRows(tid)).toHaveLength(9)
    expect(await exportedAudits(tid)).toBe(1)
  })
})
