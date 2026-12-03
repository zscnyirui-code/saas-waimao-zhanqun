// FIX-M-J5-B 导出与删除竞态 · 独立验收测试（非实现方编写，J2-03）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox（Hyperswitch），不是真实系统集成。
//
// 对应预审发现：
// C1（高）：导出起步事务在租户咨询锁内确认“没有 DELETE 步骤”后放锁，再在锁外逐个调适配器；删除不知道有进行中的导出，
//   结果删除 completed:true 与导出 completed:true（全 0 条）同时成立，审计顺序 provisioned → deleted → exported。
// C2（低）：exportId = 系统代号 + 内容 sha 前缀，两个空租户得到相同 exportId。
//
// 期望行为（逐条断言）：
// 1. 本租户存在 EXPORT 步骤为 PENDING，或 RUNNING 且 started_at 在开户同一租约（PROVISION_LEASE_MINUTES = 15 分钟）内时，
//    deleteTenantSystems 抛 AppError 'invalid_state'，不写任何 DELETE 行，不调用任何系统的 purgeTenantData。
//    RUNNING 且超过租约的 EXPORT 步骤不挡删除。别的租户的导出不挡本租户删除（跨租户）。
// 2. 正常竞态（与探针相同）：在 logto（第一个系统）的 exportTenantData 里调用删除，此时本租户 EXPORT 步骤刚建、RUNNING：
//    删除抛 invalid_state；导出 completed:true、各系统条数为真实非零值；之后数据仍在；同号重放导出不重复写审计。
// 3. 删除仍在导出起步与收尾之间完成（确定性模拟，见下）：导出必须 completed:false，不写 'j5.tenant.exported'，
//    该租户不得出现排在 'j5.tenant.deleted' 之后的 'j5.tenant.exported'；同号重放导出被墓碑拒绝（invalid_state），仍无导出审计。
//    模拟方式：在 logto 的 exportTenantData spy 里，先由表属主临时关闭 provision_run 触发器，把本租户全部 EXPORT 步骤的
//    started_at 改到 16 分钟前（模拟导出进程卡住超过租约），再调用真实的 deleteTenantSystems（应 completed:true），
//    然后才返回 logto 的原始导出结果，让导出继续走完剩余系统和收尾。
// 4. 服务层 exportId（返回值与 provision_run.external_ref）：两个空租户不同、同租户两个 requestId 不同、同号重放不变；
//    不含租户记录内容。适配器层 exportId 可以仍按内容生成，不在此测。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `e5c${String(n).padStart(5, '0')}-0000-4000-8000-0000000000e5`
const STAFF = 'e5c00000-2222-4000-8000-000000000009'
const req = (n: number) => `a5c00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-B 导出竞态独立验收核验' }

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
type ExportInput = {
  tenantId: string
  requestId: string
  requestedBy?: string | null
  reason?: string | null
}
type WithExportService = {
  exportTenantSystems(sysCtx: SystemCtx, input: ExportInput): Promise<ExportReport>
}
type AdapterExport = (tenantId: string) => Promise<{
  exportedCount: number
  exportId: string
  sha256: string
  records: readonly unknown[]
}>
type AdapterPurge = (tenantId: string) => Promise<{ deletedCount: number; proofId: string }>

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

describe('FIX-M-J5-B 导出与删除竞态、服务层 exportId（PGlite；builtin/sandbox 适配器，非真实系统）', () => {
  let t: TestDb
  const suite = createAdapterSuite({
    signingSecret: randomBytes(24).toString('hex'),
  })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const exportT = (input: ExportInput, runId: string) =>
    (gov as unknown as WithExportService).exportTenantSystems({ workflowKey: 'j5.tenant.export', runId }, input)
  const provision = (tenantId: string, requestId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId: `prov-${requestId}` }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId: `del-${requestId}` }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const marker = (tenantId: string) => `buyer-marker-race-${tenantId}`
  const seedBusiness = async (tenantId: string) => {
    await suite.inbox.openConversation({
      tenantId,
      channel: 'WEB',
      buyerHandle: marker(tenantId),
      idempotencyKey: `conv-race-${tenantId}`,
    })
    await suite.analytics.recordPageView({
      tenantId,
      siteId: `site-${tenantId}`,
      pathname: '/products/valve',
      visitorDailyHash: `vh_race_${tenantId}`,
      countryCode: 'DE',
    })
  }
  const actionRows = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{
          system: string
          status: string
          external_ref: string | null
          request_id: string
        }>(`SELECT system, status, external_ref, request_id FROM provision_run WHERE tenant_id = $1 AND action = $2 ORDER BY system`, [tenantId, action]),
      )
    ).rows
  const lifecycleAudits = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'j5.tenant.%' ORDER BY created_at, id`, [tenantId]),
      )
    ).rows.map((r) => r.action)
  const countAudit = async (tenantId: string, action: string) => (await lifecycleAudits(tenantId)).filter((a) => a === action).length
  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const spyPurges = () =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite) as unknown as { purgeTenantData: AdapterPurge }, 'purgeTenantData')] as const)
  const purgeCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[], tenantId: string) =>
    spies.reduce(
      (n, [, s]) =>
        n +
        s.mock.calls.filter(
          (c) =>
            String((c as readonly unknown[])[0])
              .trim()
              .toLowerCase() === tenantId,
        ).length,
      0,
    )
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
  // 由表属主临时关闭触发器，改写本租户 EXPORT 步骤的状态/开始时间，只为构造“卡住的导出”
  const reshapeExportSteps = async (tenantId: string, opts: { minutesAgo: number; status?: 'PENDING' | 'RUNNING' }) => {
    // 表约束 provision_run_started_shape：PENDING ⇔ started_at 为空且 attempts = 0
    const setCols =
      opts.status === 'PENDING'
        ? `status = 'PENDING', started_at = NULL, attempts = 0,`
        : `${opts.status ? `status = '${opts.status}', attempts = GREATEST(attempts, 1),` : ''} started_at = now() - interval '${opts.minutesAgo} minutes',`
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET ${setCols} updated_at = now() - interval '${opts.minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = 'EXPORT' AND status IN ('PENDING', 'RUNNING');
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
  }
  // 在 logto（第一个导出的系统）的导出里插入一段动作，之后照常返回原始导出
  const duringLogtoExport = (fn: (tenantId: string) => Promise<void>) => {
    const orig = suite.auth.exportTenantData.bind(suite.auth) as unknown as AdapterExport
    let fired = false
    vi.spyOn(suite.auth as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockImplementation(async (tid: string) => {
      if (!fired) {
        fired = true
        await fn(tid)
      }
      return orig(tid)
    })
    return () => fired
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from({ length: 16 }, (_, i) => `('${TEN(i + 1)}','fixj5bx-${i + 1}','FixJ5BX ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5bx-staff@platform.example','运维',now());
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

  it('C1 正常竞态：导出步骤刚建（RUNNING、租约内）时删除抛 invalid_state、不写 DELETE 行、不调 purge；导出以真实非零条数完成，数据仍在', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1))).completed).toBe(true)
    await seedBusiness(tid)
    const purges = spyPurges()
    let delErr: unknown = null
    let delRes: unknown = null
    const fired = duringLogtoExport(async () => {
      try {
        delRes = await del(tid, req(2))
      } catch (err) {
        delErr = err
      }
    })

    const r = await exportT({ tenantId: tid, requestId: req(3) }, 'race-1')
    expect(fired()).toBe(true)
    expect(delRes).toBeNull()
    expect(delErr).toBeInstanceOf(AppError)
    expect((delErr as AppError).code).toBe('invalid_state')
    expect(await actionRows(tid, 'DELETE')).toEqual([])
    expect(purgeCalls(purges, tid)).toBe(0)

    expect(r.completed).toBe(true)
    expect(r.failedSystems).toEqual([])
    expect(r.exportedSystems.map((e) => e.system).sort()).toEqual(ALL_SYSTEMS)
    for (const e of r.exportedSystems) expect(e.exportedCount).toBeGreaterThan(0)
    expect(json(r.exportedSystems.find((e) => e.system === 'chatwoot')?.records)).toContain(marker(tid))
    expect(Object.values(await presence(tid)).every(Boolean)).toBe(true)
    expect((await gov.listTenantMappings(P, tid)).map((m) => m.status)).toEqual(ALL_SYSTEMS.map(() => 'ACTIVE'))
    expect(await countAudit(tid, 'j5.tenant.deleted')).toBe(0)
    expect(await countAudit(tid, 'j5.tenant.exported')).toBe(1)

    // 重放同号导出：只生效一次（审计不重复、exportId 不变）
    vi.restoreAllMocks()
    const again = await exportT({ tenantId: tid, requestId: req(3) }, 'race-1-replay')
    expect(again.completed).toBe(true)
    expect(Object.fromEntries(again.exportedSystems.map((e) => [e.system, e.exportId]))).toEqual(
      Object.fromEntries(r.exportedSystems.map((e) => [e.system, e.exportId])),
    )
    expect(await countAudit(tid, 'j5.tenant.exported')).toBe(1)

    // 导出结束后（步骤全 SUCCEEDED）删除不再被导出挡住
    expect((await del(tid, req(4))).completed).toBe(true)
  })

  it('C1 租约边界：EXPORT 步骤 RUNNING 且开始于 14 分钟前（租约内）仍挡删除；PENDING（started_at 为空，不看租约）也挡删除', async () => {
    const tid = TEN(2)
    expect((await provision(tid, req(10))).completed).toBe(true)
    await seedBusiness(tid)
    const purges = spyPurges()
    const errs: unknown[] = []
    duringLogtoExport(async () => {
      await reshapeExportSteps(tid, { minutesAgo: 14 })
      try {
        await del(tid, req(11))
        errs.push('running-14min: 删除未被拒绝')
      } catch (err) {
        errs.push(err)
      }
      await reshapeExportSteps(tid, { minutesAgo: 16, status: 'PENDING' })
      try {
        await del(tid, req(12))
        errs.push('pending: 删除未被拒绝')
      } catch (err) {
        errs.push(err)
      }
      // 恢复为刚开始的 RUNNING，让导出正常收尾
      await reshapeExportSteps(tid, { minutesAgo: 0, status: 'RUNNING' })
    })
    await exportT({ tenantId: tid, requestId: req(13) }, 'lease-1')
    expect(errs).toHaveLength(2)
    for (const e of errs) {
      expect(e).toBeInstanceOf(AppError)
      expect((e as AppError).code).toBe('invalid_state')
    }
    expect(await actionRows(tid, 'DELETE')).toEqual([])
    expect(purgeCalls(purges, tid)).toBe(0)
    expect(Object.values(await presence(tid)).every(Boolean)).toBe(true)
    expect(await countAudit(tid, 'j5.tenant.deleted')).toBe(0)
  })

  it('C1 跨租户：A 的导出进行中不挡 B 的删除；B 删除不影响 A 的导出结果与数据', async () => {
    const a = TEN(3)
    const b = TEN(4)
    expect((await provision(a, req(20))).completed).toBe(true)
    expect((await provision(b, req(21))).completed).toBe(true)
    await seedBusiness(a)
    await seedBusiness(b)
    let bDel: { completed: boolean } | null = null
    duringLogtoExport(async () => {
      bDel = await del(b, req(22))
    })
    const r = await exportT({ tenantId: a, requestId: req(23) }, 'xt-1')
    expect(bDel).not.toBeNull()
    expect(bDel!.completed).toBe(true)
    expect(Object.values(await presence(b)).some(Boolean)).toBe(false)
    expect(r.completed).toBe(true)
    for (const e of r.exportedSystems) expect(e.exportedCount).toBeGreaterThan(0)
    expect(json(r)).not.toContain(marker(b))
    expect(Object.values(await presence(a)).every(Boolean)).toBe(true)
    expect(await actionRows(a, 'DELETE')).toEqual([])
  })

  it('C1 删除仍在导出中途完成（导出卡过租约后被删）：导出 completed:false、不写导出审计、deleted 之后无 exported；同号重放被墓碑拒绝', async () => {
    const tid = TEN(5)
    expect((await provision(tid, req(30))).completed).toBe(true)
    await seedBusiness(tid)
    let delRes: { completed: boolean } | null = null
    duringLogtoExport(async () => {
      // 模拟导出进程卡住超过租约：过期的 RUNNING 导出不挡删除
      await reshapeExportSteps(tid, { minutesAgo: 16 })
      delRes = await del(tid, req(31))
    })
    const r = await exportT({ tenantId: tid, requestId: req(32) }, 'late-1')

    expect(delRes).not.toBeNull()
    expect(delRes!.completed).toBe(true)
    expect(Object.values(await presence(tid)).some(Boolean)).toBe(false)

    expect(r.completed).toBe(false)
    expect(await countAudit(tid, 'j5.tenant.exported')).toBe(0)
    const audits = await lifecycleAudits(tid)
    expect(audits).toContain('j5.tenant.deleted')
    expect(audits.slice(audits.indexOf('j5.tenant.deleted'))).not.toContain('j5.tenant.exported')

    // 重放同号导出：墓碑拒绝，仍无导出审计
    vi.restoreAllMocks()
    await expectCode(exportT({ tenantId: tid, requestId: req(32) }, 'late-1-replay'), 'invalid_state')
    await expectCode(exportT({ tenantId: tid, requestId: req(32) }, 'late-1-replay2'), 'invalid_state')
    expect(await countAudit(tid, 'j5.tenant.exported')).toBe(0)
  })

  it('C2 服务层 exportId：两个空租户不同、同租户两个 requestId 不同、同号重放不变；与 external_ref 一致，不含租户记录', async () => {
    const c = TEN(6)
    const d = TEN(7)
    const rc = await exportT({ tenantId: c, requestId: req(40) }, 'id-c')
    const rd = await exportT({ tenantId: d, requestId: req(41) }, 'id-d')
    expect(rc.completed).toBe(true)
    expect(rd.completed).toBe(true)
    const ids = (r: ExportReport) => Object.fromEntries(r.exportedSystems.map((e) => [e.system, e.exportId]))
    const idC = ids(rc)
    const idD = ids(rd)
    expect(Object.keys(idC).sort()).toEqual(ALL_SYSTEMS)
    for (const s of ALL_SYSTEMS) {
      expect(rc.exportedSystems.find((e) => e.system === s)?.exportedCount).toBe(0)
      expect(idC[s]?.length).toBeGreaterThan(0)
      expect(idC[s]).not.toBe(idD[s])
    }
    // 全部 exportId 两两不同（跨系统、跨租户）
    const all = [...Object.values(idC), ...Object.values(idD)]
    expect(new Set(all).size).toBe(all.length)

    // 同租户另一个 requestId：exportId 不同
    const rc2 = await exportT({ tenantId: c, requestId: req(42) }, 'id-c2')
    const idC2 = ids(rc2)
    for (const s of ALL_SYSTEMS) expect(idC2[s]).not.toBe(idC[s])

    // 同号重放：exportId 不变
    const rcReplay = await exportT({ tenantId: c, requestId: req(40) }, 'id-c-replay')
    expect(ids(rcReplay)).toEqual(idC)

    // 台账 external_ref 与返回值一致
    for (const [tid, rid, want] of [
      [c, req(40), idC],
      [d, req(41), idD],
      [c, req(42), idC2],
    ] as const) {
      const rows = (await actionRows(tid, 'EXPORT')).filter((x) => x.request_id === rid)
      expect(rows.map((x) => x.system)).toEqual(ALL_SYSTEMS)
      for (const row of rows) {
        expect(row.status).toBe('SUCCEEDED')
        expect(row.external_ref).toBe(want[row.system])
      }
    }

    // 有数据的租户：exportId 不含租户记录
    const e = TEN(8)
    expect((await provision(e, req(43))).completed).toBe(true)
    await seedBusiness(e)
    const re = await exportT({ tenantId: e, requestId: req(44) }, 'id-e')
    expect(re.completed).toBe(true)
    for (const x of re.exportedSystems) {
      expect(x.exportId).not.toContain(marker(e))
      expect(x.exportId).not.toContain('buyer-marker')
      expect(x.exportId).not.toContain('/products/valve')
    }
  })
})
