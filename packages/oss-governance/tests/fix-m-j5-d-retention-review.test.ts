// FIX-M-J5-D 安全预审反例（独立验收测试，非实现方编写，J2-03）：保留期清理的服务侧缺陷 P1、P2。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox（Hyperswitch），不是真实系统集成。
//
// 对实现者的接口约定（逐条断言）：
// P1 “13 个月”按日历月，不是 395 天：J5_RETENTION_POLICY 的 umami / litellm / langfuse 为 { months: 13, dataClass }，
//    chatwoot 为 { days: 90, dataClass }，每条恰好有 months 或 days 之一；其余系统 null。
//    purgeExpiredTenantSystems 的截止时间：umami/litellm/langfuse 等于数据库 now() - interval '13 months'，
//    chatwoot 等于 now() - interval '90 days'（容差 10 秒）。
//    （注：在 2026-12-03 这一天 13 个月恰好等于 395 天，截止时间比对在今天区分不出两种实现，靠策略形状断言区分。）
// P2 exportTenantSystems 在本租户有进行中的 PURGE 步骤（PENDING，或 15 分钟租约内的 RUNNING）时抛 'invalid_state'，
//    不写任何 EXPORT 行、不调适配器导出；与“清理遇进行中导出被拒”对称。超过租约的 RUNNING、FAILED、SUCCEEDED 不挡；别的租户不挡。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as govModule from '../src/index.ts'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `e5e${String(n).padStart(5, '0')}-0000-4000-8000-0000000000e5`
const STAFF = 'e5e00000-2222-4000-8000-000000000009'
const req = (n: number) => `a5e00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-D 保留期清理安全预审反例核验' }

const ALL_SYSTEMS = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami']
const POLICY: Record<string, { months?: number; days?: number; dataClass: string }> = {
  chatwoot: { days: 90, dataClass: '聊天记录' },
  langfuse: { months: 13, dataClass: '模型调用记录' },
  litellm: { months: 13, dataClass: '模型调用记录' },
  umami: { months: 13, dataClass: '统计明细' },
}
const POLICY_SYSTEMS = Object.keys(POLICY).sort()

interface PurgeReport {
  completed: boolean
  purgedSystems: readonly { system: string; purgedCount: number; proofId: string; runId: string; cutoff: string }[]
  skippedSystems: readonly string[]
  failedSystems: readonly string[]
}
type PurgeInput = { tenantId: string; requestId: string; requestedBy?: string | null }
type WithPurgeService = { purgeExpiredTenantSystems(sysCtx: SystemCtx, input: PurgeInput): Promise<PurgeReport> }
type AdapterPurge = (tenantId: string, olderThan: Date) => Promise<{ purgedCount: number; proofId: string }>
type AdapterExport = (tenantId: string) => Promise<unknown>

describe('P1 J5_RETENTION_POLICY 按日历月表达 13 个月（共用规范 §5.5）', () => {
  it('umami/litellm/langfuse 为 { months: 13 }、chatwoot 为 { days: 90 }，恰好有 months 或 days 之一；其余 null', () => {
    const policy = (govModule as unknown as Record<string, unknown>).J5_RETENTION_POLICY as
      | Readonly<Record<string, { months?: number; days?: number; dataClass: string } | null>>
      | undefined
    expect(policy).toBeDefined()
    expect(Object.keys(policy ?? {}).sort()).toEqual(ALL_SYSTEMS)
    for (const k of ALL_SYSTEMS) {
      const p = policy?.[k]
      const want = POLICY[k]
      if (!want) {
        expect(p).toBeNull()
        continue
      }
      expect(p).not.toBeNull()
      const hasMonths = p?.months !== undefined
      const hasDays = p?.days !== undefined
      expect(hasMonths !== hasDays).toBe(true)
      if (want.months !== undefined) {
        expect(p?.months).toBe(want.months)
        expect(p?.days).toBeUndefined()
      } else {
        expect(p?.days).toBe(want.days)
        expect(p?.months).toBeUndefined()
      }
      expect(p?.dataClass).toContain(want.dataClass)
    }
  })
})

describe('P1 / P2 保留期清理：日历月截止时间；导出遇进行中清理被拒（PGlite；builtin/sandbox 适配器）', () => {
  let t: TestDb
  const suite = (createAdapterSuite as unknown as (o: Record<string, unknown>) => PlatformAdapterSuite)({
    signingSecret: randomBytes(24).toString('hex'),
  })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const purgeT = (input: PurgeInput, runId: string) =>
    (gov as unknown as WithPurgeService).purgeExpiredTenantSystems({ workflowKey: 'j5.tenant.retention', runId }, input)
  const exportT = (tenantId: string, requestId: string, runId: string) =>
    gov.exportTenantSystems({ workflowKey: 'j5.tenant.export', runId }, { tenantId, requestId })
  const provision = (tenantId: string, requestId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId: `prov-${requestId}` }, { tenantId, requestId })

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
  const dbIntervalCutoffMs = async (interval: string) => {
    const r = await t.db.asPlatform(P, (tx) => tx.query<{ ms: number }>(`SELECT (extract(epoch FROM now() - $1::interval) * 1000)::float8 AS ms`, [interval]))
    return Number(r.rows[0]?.ms)
  }
  const exportRows = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ system: string; status: string }>(`SELECT system, status FROM provision_run WHERE tenant_id = $1 AND action = 'EXPORT' ORDER BY system`, [
          tenantId,
        ]),
      )
    ).rows
  const spyExports = () =>
    [suite.inbox, suite.payment, suite.billing, suite.observability, suite.modelGateway, suite.auth, suite.notification, suite.workflow, suite.analytics].map(
      (a) => vi.spyOn(a as unknown as TenantSystemLifecycle & { exportTenantData: AdapterExport }, 'exportTenantData'),
    )
  const exportCalls = (spies: readonly { mock: { calls: unknown[] } }[]) => spies.reduce((n, s) => n + s.mock.calls.length, 0)

  // 直接造一行本租户的 PURGE 步骤（模拟清理进程正在跑），返回行 id
  const insertPurgeStep = async (tenantId: string, requestId: string, system: string, status: 'PENDING' | 'RUNNING') =>
    t.db.asPlatform(P, async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
         VALUES ($1, $2, 'PURGE', $3, $4) RETURNING id`,
        [tenantId, requestId, system, `purge:${tenantId}:${requestId}:${system}`],
      )
      const id = ins.rows[0]?.id ?? ''
      if (status === 'RUNNING') await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [id])
      return id
    })
  // 由表属主临时关闭触发器，把该步骤的开始时间改到 minutesAgo 分钟前（只为构造“卡住的清理”）
  const ageStep = async (id: string, minutesAgo: number) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes', updated_at = now() - interval '${minutesAgo} minutes'
       WHERE id = '${id}';
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
  }
  // 0145 触发器不允许 PENDING 直接到终态：PENDING 先推进到 RUNNING，再到 SUCCEEDED / FAILED
  const finishStep = (id: string, status: 'SUCCEEDED' | 'FAILED') =>
    t.db.asPlatform(P, async (tx) => {
      await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1 AND status = 'PENDING'`, [id])
      return status === 'SUCCEEDED'
        ? tx.query(`UPDATE provision_run SET status = 'SUCCEEDED', result = '{}'::jsonb WHERE id = $1`, [id])
        : tx.query(`UPDATE provision_run SET status = 'FAILED', last_error = '模拟失败' WHERE id = $1`, [id])
    })

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 12 }, (_, i) => `('${TEN(i + 1)}','fixj5dr-${i + 1}','FixJ5DR ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5dr-staff@platform.example','运维',now());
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

  it('P1 截止时间：umami/litellm/langfuse = 数据库 now() - 13 个月（日历月），chatwoot = now() - 90 天；与传给适配器的一致', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1))).completed).toBe(true)
    const r = await purgeT({ tenantId: tid, requestId: req(2) }, 'p1-cut')
    expect(r.completed).toBe(true)
    expect(r.purgedSystems.map((e) => e.system).sort()).toEqual(POLICY_SYSTEMS)
    const m13 = await dbIntervalCutoffMs('13 months')
    const d90 = await dbIntervalCutoffMs('90 days')
    for (const e of r.purgedSystems) {
      const want = e.system === 'chatwoot' ? d90 : m13
      const got = Date.parse(e.cutoff)
      expect(Number.isNaN(got)).toBe(false)
      expect(Math.abs(got - want)).toBeLessThan(10_000)
    }
  })

  it('P2 本租户有 PENDING 的 PURGE 步骤：导出 invalid_state（含大小写/空白变体），不写 EXPORT 行、不调适配器导出；完成后同号导出可完成', async () => {
    const tid = TEN(2)
    expect((await provision(tid, req(10))).completed).toBe(true)
    const stepId = await insertPurgeStep(tid, req(11), 'umami', 'PENDING')
    const spies = spyExports()
    await expectCode(exportT(tid, req(12), 'e2-1'), 'invalid_state')
    await expectCode(exportT(` ${tid.toUpperCase()} `, req(12), 'e2-2'), 'invalid_state')
    expect(exportCalls(spies)).toBe(0)
    for (const s of spies) s.mockRestore()
    expect(await exportRows(tid)).toEqual([])

    await finishStep(stepId, 'SUCCEEDED')
    expect((await exportT(tid, req(12), 'e2-ok')).completed).toBe(true)
    expect(await exportRows(tid)).toHaveLength(ALL_SYSTEMS.length)
  })

  it('P2 本租户有租约内 RUNNING 的 PURGE 步骤（刚开始、14 分钟前开始）：导出 invalid_state，不写 EXPORT 行', async () => {
    const tid = TEN(3)
    expect((await provision(tid, req(20))).completed).toBe(true)
    const stepId = await insertPurgeStep(tid, req(21), 'chatwoot', 'RUNNING')
    await expectCode(exportT(tid, req(22), 'e3-1'), 'invalid_state')
    await ageStep(stepId, 14)
    const spies = spyExports()
    await expectCode(exportT(tid, req(22), 'e3-2'), 'invalid_state')
    expect(exportCalls(spies)).toBe(0)
    for (const s of spies) s.mockRestore()
    expect(await exportRows(tid)).toEqual([])
  })

  it('P2 超过 15 分钟租约的 RUNNING（16 分钟前开始，视为崩溃残留）不挡导出', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(30))).completed).toBe(true)
    const stepId = await insertPurgeStep(tid, req(31), 'litellm', 'RUNNING')
    await ageStep(stepId, 16)
    expect((await exportT(tid, req(32), 'e4')).completed).toBe(true)
    expect(await exportRows(tid)).toHaveLength(ALL_SYSTEMS.length)
  })

  it('P2 FAILED 的 PURGE 步骤（上次清理没清完）不挡导出；别的租户进行中的清理不挡本租户导出', async () => {
    const tid = TEN(5)
    const other = TEN(6)
    expect((await provision(tid, req(40))).completed).toBe(true)
    const failed = await insertPurgeStep(tid, req(41), 'umami', 'RUNNING')
    await finishStep(failed, 'FAILED')
    await insertPurgeStep(other, req(42), 'umami', 'PENDING')
    expect((await exportT(tid, req(43), 'e5')).completed).toBe(true)
    await expectCode(exportT(other, req(44), 'e5-other'), 'invalid_state')
    expect(await exportRows(other)).toEqual([])
  })

  it('P2 真实竞态：清理跑到 chatwoot 适配器时发起导出 → invalid_state、无 EXPORT 行；清理照常完成，之后导出可完成', async () => {
    const tid = TEN(7)
    expect((await provision(tid, req(50))).completed).toBe(true)
    const inbox = suite.inbox as unknown as { purgeExpiredTenantData: AdapterPurge }
    const orig = inbox.purgeExpiredTenantData.bind(inbox)
    let raced: unknown = 'not-run'
    vi.spyOn(inbox, 'purgeExpiredTenantData').mockImplementationOnce(async (a, b) => {
      try {
        await exportT(tid, req(51), 'e7-race')
        raced = 'resolved'
      } catch (err) {
        raced = err
      }
      return orig(a, b)
    })
    const r = await purgeT({ tenantId: tid, requestId: req(52) }, 'p7')
    vi.restoreAllMocks()
    expect(r.completed).toBe(true)
    expect(raced).toBeInstanceOf(AppError)
    expect((raced as AppError).code).toBe('invalid_state')
    expect(await exportRows(tid)).toEqual([])
    expect((await exportT(tid, req(51), 'e7-after')).completed).toBe(true)
  })
})
