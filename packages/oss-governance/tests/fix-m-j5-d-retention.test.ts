// FIX-M-J5-D 独立验收测试（非实现方编写，J2-03）：J5-09 保留期限到期清理——“逐个系统执行并留下记录；任何一个系统没做完，这次请求就不算完成”。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox（Hyperswitch），不是真实系统集成。
//
// 对实现者的接口约定（逐条断言）：
// - @platform/oss-governance 导出 J5_RETENTION_POLICY（按 9 个受管系统的 db key）：
//   umami { months: 13 }（统计明细，日历月）、litellm { months: 13 }（模型调用记录）、langfuse { months: 13 }（模型调用记录）、
//   chatwoot { days: 90 }（聊天记录），其余 null（FIX-M-J5-D 安全预审 P1：13 个月按日历月，不是 395 天）
// - PgOssGovernanceService.purgeExpiredTenantSystems(sysCtx, { tenantId, requestId, requestedBy? })
//   => { completed, purgedSystems: { system, purgedCount, proofId, runId, cutoff }[], skippedSystems, failedSystems }
//   * 截止时间 = 数据库 now() 减该系统的保留期（interval '13 months' / '90 days'，不是 JS 时钟）；null 策略的系统进 skippedSystems，不写 provision_run、不调适配器
//   * 每个有策略的系统一行 provision_run（action 'PURGE'）：SUCCEEDED 时 external_ref = proofId，result 含 purgedCount / cutoff / proofId，
//     不含租户数据；适配器抛错 → FAILED、进 failedSystems、completed false；同号重跑只重试失败的，已成功的返回记录值、不再调适配器
//   * completed 时该 requestId 恰好一条审计 'j5.tenant.retention_purged'（重放不重复）；未完成时没有
//   * requestId 已用于别的租户或别的动作 → 'idempotency_conflict'；已删除（墓碑）或删除进行中 → 'invalid_state'；
//     同租户有进行中的导出（租约内 RUNNING 的 EXPORT 步骤）→ 'invalid_state'（导出快照不能被悄悄削薄）
//   * tenantId / requestId trim + 小写规范化
// - 适配器时钟经 createAdapterSuite({ now }) 注入，用来造“旧记录”。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as govModule from '../src/index.ts'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `e5d${String(n).padStart(5, '0')}-0000-4000-8000-0000000000e5`
const STAFF = 'e5d00000-2222-4000-8000-000000000009'
const req = (n: number) => `a5d00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-D 保留期清理独立验收核验' }
const DAY = 86_400_000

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
const POLICY_DAYS: Record<string, number> = { chatwoot: 90, langfuse: 395, litellm: 395, umami: 395 }
// 保留期按数据库 interval 表达（P1：13 个月为日历月）；POLICY_DAYS 只用来判断哪些系统有保留期
const POLICY_INTERVAL: Record<string, string> = { chatwoot: '90 days', langfuse: '13 months', litellm: '13 months', umami: '13 months' }
const POLICY_SYSTEMS = Object.keys(POLICY_DAYS).sort()
const SKIPPED_SYSTEMS = ALL_SYSTEMS.filter((k) => !(k in POLICY_DAYS))

interface PurgedSystem {
  system: string
  purgedCount: number
  proofId: string
  runId: string
  cutoff: string
}
interface PurgeReport {
  completed: boolean
  purgedSystems: readonly PurgedSystem[]
  skippedSystems: readonly string[]
  failedSystems: readonly string[]
}
type PurgeInput = { tenantId: string; requestId: string; requestedBy?: string | null }
type WithPurgeService = { purgeExpiredTenantSystems(sysCtx: SystemCtx, input: PurgeInput): Promise<PurgeReport> }
type ExportInput = { tenantId: string; requestId: string }
type WithExportService = { exportTenantSystems(sysCtx: SystemCtx, input: ExportInput): Promise<{ completed: boolean }> }
type AdapterPurge = (tenantId: string, olderThan: Date) => Promise<{ purgedCount: number; proofId: string }>
type AdapterExport = (tenantId: string) => Promise<{ exportedCount: number; sha256: string; records: readonly unknown[] }>

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

describe('FIX-M-J5-D 保留期限：J5_RETENTION_POLICY（共用规范 §5.5）', () => {
  it('按 9 个受管系统给出：umami/litellm/langfuse 13 个月（日历月）、chatwoot 90 天，其余 null；dataClass 非空', () => {
    const policy = (govModule as unknown as Record<string, unknown>).J5_RETENTION_POLICY as
      | Readonly<Record<string, { months?: number; days?: number; dataClass: string } | null>>
      | undefined
    expect(policy).toBeDefined()
    expect(Object.keys(policy ?? {}).sort()).toEqual(ALL_SYSTEMS)
    for (const k of ALL_SYSTEMS) {
      const p = policy?.[k]
      if (k in POLICY_DAYS) {
        if (k === 'chatwoot') expect([p?.days, p?.months]).toEqual([90, undefined])
        else expect([p?.months, p?.days]).toEqual([13, undefined])
        expect(typeof p?.dataClass).toBe('string')
        expect(p?.dataClass.trim().length).toBeGreaterThan(0)
      } else {
        expect(p).toBeNull()
      }
    }
    expect(policy?.umami?.dataClass).toContain('统计明细')
    expect(policy?.litellm?.dataClass).toContain('模型调用记录')
    expect(policy?.langfuse?.dataClass).toContain('模型调用记录')
    expect(policy?.chatwoot?.dataClass).toContain('聊天记录')
  })
})

describe('FIX-M-J5-D 保留期清理：逐个系统执行、留记录、未全部完成不算完成（PGlite；builtin/sandbox 适配器）', () => {
  let t: TestDb
  // 适配器时钟可注入：clockMs 为 null 时用真实时间
  let clockMs: number | null = null
  const suite = (createAdapterSuite as unknown as (o: Record<string, unknown>) => PlatformAdapterSuite)({
    signingSecret: randomBytes(24).toString('hex'),
    now: () => new Date(clockMs ?? Date.now()),
  })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const purgeT = (input: PurgeInput, runId: string) =>
    (gov as unknown as WithPurgeService).purgeExpiredTenantSystems({ workflowKey: 'j5.tenant.retention', runId }, input)
  const exportT = (input: ExportInput, runId: string) =>
    (gov as unknown as WithExportService).exportTenantSystems({ workflowKey: 'j5.tenant.export', runId }, input)
  const provision = (tenantId: string, requestId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId: `prov-${requestId}` }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId: `del-${requestId}` }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })

  const at = async <T>(msAgo: number, fn: () => Promise<T>): Promise<T> => {
    clockMs = Date.now() - msAgo
    try {
      return await fn()
    } finally {
      clockMs = null
    }
  }
  // 每个有保留期的系统各写一条带标记的业务记录；另在两个无保留期的系统（lago、novu）写数据
  const seedAt = async (tenantId: string, tag: string, msAgo: number) =>
    at(msAgo, async () => {
      await suite.inbox.openConversation({ tenantId, channel: 'WEB', buyerHandle: `buyer-${tag}-${tenantId}`, idempotencyKey: `conv-${tag}-${tenantId}` })
      await suite.analytics.recordPageView({
        tenantId,
        siteId: `site-${tenantId}`,
        pathname: `/p/${tag}`,
        visitorDailyHash: `vh_${tag}_${tenantId}`,
        countryCode: 'DE',
      })
      await suite.modelGateway.completeChat({
        tenantId,
        taskKey: `task-${tag}-${tenantId}`,
        primaryModel: 'deepseek-chat',
        fallbackModel: 'qwen-plus',
        dataLevel: 'INTERNAL',
        promptText: 'MOQ?',
      })
      await suite.observability.recordTrace({
        tenantId,
        traceName: `trace-${tag}-${tenantId}`,
        model: 'deepseek-chat',
        redactedInput: '[REDACTED]',
        latencyMs: 100,
      })
      await suite.billing.creditTenantWallet({ tenantId, currency: 'USD', amountMicros: 25_000_000n, idempotencyKey: `credit-${tag}-${tenantId}` })
      await suite.notification.triggerWorkflow({
        tenantId,
        eventKey: 'inquiry.received',
        recipient: `ops-${tag}@example.com`,
        channel: 'IN_APP',
        idempotencyKey: `notif-${tag}-${tenantId}`,
      })
    })

  const purgeRows = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{
          id: string
          system: string
          status: string
          request_id: string
          external_ref: string | null
          result: Record<string, unknown> | null
          last_error: string | null
          requested_by: string | null
        }>(
          `SELECT id, system, status, request_id, external_ref, result, last_error, requested_by
             FROM provision_run WHERE tenant_id = $1 AND action = 'PURGE' ORDER BY system`,
          [tenantId],
        ),
      )
    ).rows
  const purgedAudits = async (tenantId: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM audit_log
            WHERE tenant_id = $1 AND action = 'j5.tenant.retention_purged' AND ($2::text IS NULL OR metadata->>'requestId' = $2)`,
          [tenantId, requestId ?? null],
        ),
      )
    ).rows[0]?.c ?? -1
  const dbCutoffMs = async (interval: string) => {
    const r = await t.db.asPlatform(P, (tx) => tx.query<{ ms: number }>(`SELECT (extract(epoch FROM now() - $1::interval) * 1000)::float8 AS ms`, [interval]))
    return Number(r.rows[0]?.ms)
  }
  const spyPurges = () =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite) as unknown as { purgeExpiredTenantData: AdapterPurge }, 'purgeExpiredTenantData')] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)
  const bySystem = (r: PurgeReport) => Object.fromEntries(r.purgedSystems.map((e) => [e.system, e]))
  const shaOf = async (key: string, tenantId: string) => {
    const pick = SYSTEM_ADAPTERS.find(([k]) => k === key)?.[1]
    if (!pick) throw new Error(key)
    return (await (pick(suite) as unknown as { exportTenantData: AdapterExport }).exportTenantData(tenantId)).sha256
  }
  const allShas = async (tenantId: string) => {
    const out: Record<string, string> = {}
    for (const k of ALL_SYSTEMS) out[k] = await shaOf(k, tenantId)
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
    const vals = Array.from({ length: 14 }, (_, i) => `('${TEN(i + 1)}','fixj5d-${i + 1}','FixJ5D ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5d-staff@platform.example','运维',now());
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
    clockMs = null
  })

  it('端到端：按各系统天数清理 A 的过期记录，A 的新记录与 B 的全部记录不动，无保留期系统不动；4 行 PURGE 记录、截止时间取数据库时间、恰好一条审计', async () => {
    const a = TEN(1)
    const b = TEN(2)
    expect((await provision(a, req(1))).completed).toBe(true)
    expect((await provision(b, req(2))).completed).toBe(true)
    await seedAt(a, 'old', 400 * DAY) // 超过 395 天：四个系统都该删
    await seedAt(a, 'mid', 100 * DAY) // 超过 90 天但不到 395 天：只有 chatwoot 该删
    await seedAt(a, 'new', 1 * DAY)
    await seedAt(b, 'old', 400 * DAY)
    const bBefore = await allShas(b)
    const aSkippedBefore = Object.fromEntries(await Promise.all(SKIPPED_SYSTEMS.map(async (k) => [k, await shaOf(k, a)] as const)))

    const spies = spyPurges()
    const r = await purgeT({ tenantId: a, requestId: req(3), requestedBy: STAFF }, 'p1')
    // 只调有保留期的系统，传的是规范化租户 id 和 Date 截止时间
    for (const [key, spy] of spies) {
      if (key in POLICY_DAYS) {
        expect(spy).toHaveBeenCalledTimes(1)
        expect(spy.mock.calls[0]?.[0]).toBe(a)
        expect(spy.mock.calls[0]?.[1]).toBeInstanceOf(Date)
      } else {
        expect(spy).not.toHaveBeenCalled()
      }
    }
    expect(r.completed).toBe(true)
    expect(r.failedSystems).toEqual([])
    expect([...r.skippedSystems].sort()).toEqual(SKIPPED_SYSTEMS)
    expect(r.purgedSystems.map((e) => e.system).sort()).toEqual(POLICY_SYSTEMS)

    // 截止时间 = 数据库 now() - 保留期 interval（容差 10 秒），且与传给适配器的一致
    for (const e of r.purgedSystems) {
      const expected = await dbCutoffMs(POLICY_INTERVAL[e.system] ?? 'invalid')
      const got = Date.parse(e.cutoff)
      expect(Number.isNaN(got)).toBe(false)
      expect(Math.abs(got - expected)).toBeLessThan(10_000)
      const spy = spies.find(([k]) => k === e.system)?.[1]
      const passed = spy?.mock.calls[0]?.[1] as Date
      expect(Math.abs(passed.getTime() - got)).toBeLessThan(1000)
      expect(e.proofId.trim().length).toBeGreaterThan(0)
    }
    // chatwoot 与 umami 的截止时间之差等于数据库里 '90 days' 与 '13 months' 两个截止之差：证明按系统取保留期
    const gapMs = (await dbCutoffMs('90 days')) - (await dbCutoffMs('13 months'))
    expect(Math.round((Date.parse(bySystem(r).chatwoot?.cutoff ?? '') - Date.parse(bySystem(r).umami?.cutoff ?? '')) / DAY)).toBe(Math.round(gapMs / DAY))
    for (const [, s] of spies) s.mockRestore()

    // 行为：A 的过期记录没了，未过期的还在
    expect(suite.inbox.listConversations(a).map((c) => c.buyerHandle)).toEqual([`buyer-new-${a}`])
    expect(bySystem(r).chatwoot?.purgedCount).toBe(2)
    expect(
      suite.modelGateway
        .listTenantCalls(a)
        .map((c) => c.taskKey)
        .sort(),
    ).toEqual([`task-mid-${a}`, `task-new-${a}`])
    expect(bySystem(r).litellm?.purgedCount).toBe(1)
    expect(
      suite.observability
        .listTraces(a)
        .map((x) => x.traceName)
        .sort(),
    ).toEqual([`trace-mid-${a}`, `trace-new-${a}`])
    expect(bySystem(r).langfuse?.purgedCount).toBe(1)
    const umamiA = json((await (suite.analytics as unknown as { exportTenantData: AdapterExport }).exportTenantData(a)).records)
    expect(umamiA).not.toContain(`vh_old_${a}`)
    expect(umamiA).toContain(`vh_mid_${a}`)
    expect(umamiA).toContain(`vh_new_${a}`)
    expect(bySystem(r).umami?.purgedCount).toBeGreaterThan(0)
    // B 一条不动；A 在无保留期系统里的数据不动；A 各系统的组织对象仍在、映射仍 ACTIVE
    expect(await allShas(b)).toEqual(bBefore)
    expect(suite.inbox.listConversations(b).map((c) => c.buyerHandle)).toEqual([`buyer-old-${b}`])
    for (const k of SKIPPED_SYSTEMS) expect(await shaOf(k, a)).toBe(aSkippedBefore[k])
    for (const [, pick] of SYSTEM_ADAPTERS) expect(await pick(suite).hasAnyTenantData(a)).toBe(true)
    expect((await gov.listTenantMappings(P, a)).map((m) => m.status)).toEqual(ALL_SYSTEMS.map(() => 'ACTIVE'))

    // 台账：只有 4 行 PURGE，SUCCEEDED，external_ref = proofId，result 含 purgedCount/cutoff/proofId、不含租户数据
    const rows = await purgeRows(a)
    expect(rows.map((x) => x.system)).toEqual(POLICY_SYSTEMS)
    for (const row of rows) {
      const e = bySystem(r)[row.system]
      expect(row.status).toBe('SUCCEEDED')
      expect(row.request_id).toBe(req(3))
      expect(row.requested_by).toBe(STAFF)
      expect(row.id).toBe(e?.runId)
      expect(row.external_ref).toBe(e?.proofId)
      expect(row.result).toMatchObject({ purgedCount: e?.purgedCount, proofId: e?.proofId })
      expect(Date.parse(String(row.result?.cutoff))).toBe(Date.parse(e?.cutoff ?? ''))
      const body = json(row.result)
      for (const marker of ['buyer-old', 'vh_old', 'task-old', 'trace-old']) expect(body).not.toContain(marker)
    }
    expect(await purgeRows(b)).toEqual([])
    expect(await purgedAudits(a, req(3))).toBe(1)
    expect(await purgedAudits(a)).toBe(1)
    expect(await purgedAudits(b)).toBe(0)

    // 清理不会把删除挡住：之后完整删除照常完成
    expect((await del(a, req(4))).completed).toBe(true)
  })

  it('未开户（没有映射）但 chatwoot 里有过期会话的租户：仍写 4 行 PURGE 并清掉；requestedBy 缺省时 requested_by 为空', async () => {
    const tid = TEN(3)
    await at(200 * DAY, () => suite.inbox.openConversation({ tenantId: tid, channel: 'WEB', buyerHandle: `buyer-orphan-${tid}`, idempotencyKey: `c-${tid}` }))
    expect(await gov.listTenantMappings(P, tid)).toHaveLength(0)
    const r = await purgeT({ tenantId: tid, requestId: req(10) }, 'p3')
    expect(r.completed).toBe(true)
    expect(bySystem(r).chatwoot?.purgedCount).toBe(1)
    for (const k of POLICY_SYSTEMS.filter((x) => x !== 'chatwoot')) expect(bySystem(r)[k]?.purgedCount).toBe(0)
    expect(suite.inbox.listConversations(tid)).toEqual([])
    const rows = await purgeRows(tid)
    expect(rows.map((x) => [x.system, x.status, x.requested_by])).toEqual(POLICY_SYSTEMS.map((k) => [k, 'SUCCEEDED', null]))
    expect(await purgedAudits(tid, req(10))).toBe(1)
  })

  it('一个系统失败：completed false、只有它进 failedSystems、FAILED 行带错误、无审计；同号重跑只重试它；再重放两次不调适配器、不加行、审计仍一条', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(20))).completed).toBe(true)
    await seedAt(tid, 'old', 400 * DAY)

    vi.spyOn(suite.analytics as unknown as { purgeExpiredTenantData: AdapterPurge }, 'purgeExpiredTenantData').mockRejectedValueOnce(
      new Error('模拟 umami 清理超时'),
    )
    const r1 = await purgeT({ tenantId: tid, requestId: req(21) }, 'p4-1')
    vi.restoreAllMocks()
    expect(r1.completed).toBe(false)
    expect(r1.failedSystems).toEqual(['umami'])
    expect(r1.purgedSystems.map((e) => e.system).sort()).toEqual(POLICY_SYSTEMS.filter((k) => k !== 'umami'))
    const rows1 = await purgeRows(tid)
    expect(rows1.map((x) => [x.system, x.status])).toEqual(POLICY_SYSTEMS.map((k) => [k, k === 'umami' ? 'FAILED' : 'SUCCEEDED']))
    expect(rows1.find((x) => x.system === 'umami')?.last_error).toContain('模拟 umami 清理超时')
    expect(await purgedAudits(tid)).toBe(0)
    // umami 的过期明细还在（没清成），其余已清
    expect(json((await (suite.analytics as unknown as { exportTenantData: AdapterExport }).exportTenantData(tid)).records)).toContain(`vh_old_${tid}`)
    expect(suite.inbox.listConversations(tid)).toEqual([])

    const spies = spyPurges()
    const r2 = await purgeT({ tenantId: tid, requestId: req(21) }, 'p4-2')
    for (const [key, spy] of spies) expect(spy).toHaveBeenCalledTimes(key === 'umami' ? 1 : 0)
    for (const [, s] of spies) s.mockRestore()
    expect(r2.completed).toBe(true)
    expect(r2.failedSystems).toEqual([])
    expect(r2.purgedSystems.map((e) => e.system).sort()).toEqual(POLICY_SYSTEMS)
    const first = bySystem(r1)
    for (const e of r2.purgedSystems) {
      if (e.system === 'umami') {
        expect(e.purgedCount).toBeGreaterThan(0)
        continue
      }
      expect(e.purgedCount).toBe(first[e.system]?.purgedCount)
      expect(e.proofId).toBe(first[e.system]?.proofId)
      expect(e.runId).toBe(first[e.system]?.runId)
    }
    expect(bySystem(r2).chatwoot?.purgedCount).toBe(1)
    expect(json((await (suite.analytics as unknown as { exportTenantData: AdapterExport }).exportTenantData(tid)).records)).not.toContain(`vh_old_${tid}`)
    expect((await purgeRows(tid)).every((x) => x.status === 'SUCCEEDED')).toBe(true)
    expect(await purgedAudits(tid, req(21))).toBe(1)

    for (let i = 0; i < 2; i++) {
      const again = spyPurges()
      const r3 = await purgeT({ tenantId: tid, requestId: req(21) }, `p4-3-${i}`)
      expect(totalCalls(again)).toBe(0)
      for (const [, s] of again) s.mockRestore()
      expect(r3.completed).toBe(true)
      expect(r3.purgedSystems).toHaveLength(4)
      expect(bySystem(r3).umami?.proofId).toBe(bySystem(r2).umami?.proofId)
      expect(bySystem(r3).umami?.purgedCount).toBe(bySystem(r2).umami?.purgedCount)
    }
    expect(await purgeRows(tid)).toHaveLength(4)
    expect(await purgedAudits(tid)).toBe(1)
  })

  it('requestId 已被别的租户用于清理：idempotency_conflict（含大小写/空白变体），不调适配器、不写行、无审计', async () => {
    const owner = TEN(5)
    const intruder = TEN(6)
    expect((await purgeT({ tenantId: owner, requestId: req(30) }, 'p5-own')).completed).toBe(true)
    const spies = spyPurges()
    for (let i = 0; i < 2; i++) await expectCode(purgeT({ tenantId: intruder, requestId: req(30) }, `p5-bad-${i}`), 'idempotency_conflict')
    await expectCode(purgeT({ tenantId: intruder, requestId: ` ${req(30).toUpperCase()} ` }, 'p5-upper'), 'idempotency_conflict')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await purgeRows(intruder)).toEqual([])
    expect(await purgedAudits(intruder)).toBe(0)
  })

  it('requestId 已用于别的动作：开户号不能拿来清理；清理号不能拿去导出或开户', async () => {
    const tid = TEN(7)
    expect((await provision(tid, req(40))).completed).toBe(true)
    const spies = spyPurges()
    await expectCode(purgeT({ tenantId: tid, requestId: req(40) }, 'p7-bad'), 'idempotency_conflict')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await purgeRows(tid)).toEqual([])

    expect((await purgeT({ tenantId: tid, requestId: req(41) }, 'p7-ok')).completed).toBe(true)
    await expectCode(exportT({ tenantId: tid, requestId: req(41) }, 'p7-exp'), 'idempotency_conflict')
    await expectCode(provision(tid, req(41)), 'idempotency_conflict')
    expect(await purgeRows(tid)).toHaveLength(4)
  })

  it('已完成删除（墓碑）的租户：invalid_state（含大小写变体），不调适配器、不写 PURGE 行、无审计', async () => {
    const tid = TEN(8)
    expect((await provision(tid, req(50))).completed).toBe(true)
    expect((await del(tid, req(51))).completed).toBe(true)
    const spies = spyPurges()
    await expectCode(purgeT({ tenantId: tid, requestId: req(52) }, 'p8'), 'invalid_state')
    await expectCode(purgeT({ tenantId: ` ${tid.toUpperCase()} `, requestId: req(53) }, 'p8-upper'), 'invalid_state')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await purgeRows(tid)).toEqual([])
    expect(await purgedAudits(tid)).toBe(0)
  })

  it('删除进行中（DELETE 步骤未全部成功）：invalid_state；之前未完成的清理同号重跑同样被拒，台账不变', async () => {
    const tid = TEN(9)
    expect((await provision(tid, req(60))).completed).toBe(true)
    vi.spyOn(suite.inbox as unknown as { purgeExpiredTenantData: AdapterPurge }, 'purgeExpiredTenantData').mockRejectedValueOnce(new Error('chatwoot 超时'))
    const half = await purgeT({ tenantId: tid, requestId: req(61) }, 'p9-half')
    vi.restoreAllMocks()
    expect(half.completed).toBe(false)
    const rowsBefore = await purgeRows(tid)

    vi.spyOn(suite.analytics, 'purgeTenantData').mockRejectedValueOnce(new Error('umami 删除失败'))
    const d = await del(tid, req(62))
    vi.restoreAllMocks()
    expect(d.completed).toBe(false)

    const spies = spyPurges()
    await expectCode(purgeT({ tenantId: tid, requestId: req(63) }, 'p9-new'), 'invalid_state')
    await expectCode(purgeT({ tenantId: tid, requestId: req(61) }, 'p9-rerun'), 'invalid_state')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    const rowsAfter = await purgeRows(tid)
    expect(rowsAfter.map((x) => [x.system, x.status, x.request_id])).toEqual(rowsBefore.map((x) => [x.system, x.status, x.request_id]))
    expect(await purgedAudits(tid)).toBe(0)
  })

  it('同租户有进行中的导出（租约内 RUNNING 的 EXPORT 步骤）：清理 invalid_state、不调适配器、不写行；导出结束后同号清理可完成；别的租户的导出不挡', async () => {
    const tid = TEN(10)
    const other = TEN(11)
    expect((await provision(tid, req(70))).completed).toBe(true)
    await seedAt(tid, 'old', 400 * DAY)
    // 模拟导出进程正在跑：建一行 EXPORT 并推进到 RUNNING（started_at 由触发器盖为数据库 now()）
    const exportReq = req(71)
    const runId = await t.db.asPlatform(P, async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
         VALUES ($1, $2, 'EXPORT', 'umami', $3) RETURNING id`,
        [tid, exportReq, `exp:${tid}:${exportReq}:umami`],
      )
      const id = ins.rows[0]?.id ?? ''
      await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [id])
      return id
    })

    const spies = spyPurges()
    await expectCode(purgeT({ tenantId: tid, requestId: req(72) }, 'p10-blocked'), 'invalid_state')
    await expectCode(purgeT({ tenantId: tid.toUpperCase(), requestId: req(72) }, 'p10-blocked-upper'), 'invalid_state')
    expect(totalCalls(spies)).toBe(0)
    for (const [, s] of spies) s.mockRestore()
    expect(await purgeRows(tid)).toEqual([])
    expect(suite.inbox.listConversations(tid)).toHaveLength(1)

    // 别的租户不受影响
    expect((await purgeT({ tenantId: other, requestId: req(73) }, 'p10-other')).completed).toBe(true)

    await t.db.asPlatform(P, (tx) => tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', result = '{}'::jsonb WHERE id = $1`, [runId]))
    const r = await purgeT({ tenantId: tid, requestId: req(72) }, 'p10-ok')
    expect(r.completed).toBe(true)
    expect(suite.inbox.listConversations(tid)).toEqual([])
    expect(await purgedAudits(tid, req(72))).toBe(1)
  })

  it('标识规范化：tenantId 与 requestId 大写加空白，与规范值等价；适配器收到规范化 id；变体重放不重复调用、不加行、不加审计', async () => {
    const tid = TEN(12)
    expect((await provision(tid, req(80))).completed).toBe(true)
    await seedAt(tid, 'old', 400 * DAY)
    const spies = spyPurges()
    const r1 = await purgeT({ tenantId: `  ${tid.toUpperCase()}\t`, requestId: ` ${req(81).toUpperCase()} ` }, 'p12-1')
    for (const [key, spy] of spies) {
      if (!(key in POLICY_DAYS)) continue
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy.mock.calls[0]?.[0]).toBe(tid)
    }
    for (const [, s] of spies) s.mockRestore()
    expect(r1.completed).toBe(true)
    expect(suite.inbox.listConversations(tid)).toEqual([])
    const rows = await purgeRows(tid)
    expect(rows).toHaveLength(4)
    expect(rows.every((x) => x.request_id === req(81))).toBe(true)

    const again = spyPurges()
    const r2 = await purgeT({ tenantId: tid, requestId: req(81) }, 'p12-2')
    const r3 = await purgeT({ tenantId: tid.toUpperCase(), requestId: req(81).toUpperCase() }, 'p12-3')
    expect(totalCalls(again)).toBe(0)
    for (const [, s] of again) s.mockRestore()
    for (const r of [r2, r3]) {
      expect(r.completed).toBe(true)
      for (const e of r.purgedSystems) expect(e.proofId).toBe(bySystem(r1)[e.system]?.proofId)
    }
    expect(await purgeRows(tid)).toHaveLength(4)
    expect(await purgedAudits(tid)).toBe(1)
  })
})
