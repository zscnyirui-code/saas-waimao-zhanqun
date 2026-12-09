// FU-M-J5-B-TAIL 独立验收测试（非实现方编写，J2-03）：覆盖 FIX-M-J5-B 交叉评审 L1–L7 全部余项。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox（Hyperswitch），不是真实系统集成。
//
// 对实现者的接口约定（保持对既有测试 100% 向后兼容）：
// 1. createPgOssGovernanceService({ db, suite, exportSalt?, authorizeExport? })
//    - exportSalt?: string
//    - authorizeExport?: (ctx: { tenantId: string; requestedBy: string | null; actorTenantId?: string | null; action: 'EXPORT' | 'FETCH_EXPORT' }) => void | Promise<void>
// 2. exportTenantSystems(sysCtx, { tenantId, requestId, requestedBy?, reason?, actorTenantId? })
//    - TenantExportSystemResult 新增 artifactPath?: string、saltedDigest?: string
// 3. PgOssGovernanceService.getTenantExportArtifact(sysCtx, { tenantId, requestId, requestedBy?, actorTenantId? })
//    => { tenantId, requestId, systems: { system, exportId, sha256, saltedDigest, exportedCount, artifactPath, records }[] }
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { Db, SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService, type PgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `f5b${String(n).padStart(5, '0')}-0000-4000-8000-0000000000f5`
const STAFF = 'f5b00000-2222-4000-8000-000000000009'
const req = (n: number) => `b5b00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FU-M-J5-B-TAIL 独立验收核验' }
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

type AuthorizeExportFn = (ctx: {
  tenantId: string
  requestedBy: string | null
  actorTenantId?: string | null
  action: 'EXPORT' | 'FETCH_EXPORT'
}) => void | Promise<void>

interface ExtendedExportedSystem {
  readonly system: string
  readonly exportId: string
  readonly sha256: string
  readonly saltedDigest?: string
  readonly artifactPath?: string
  readonly exportedCount: number
  readonly runId: string
  readonly records: readonly unknown[] | null
}

interface ExtendedExportReport {
  readonly completed: boolean
  readonly exportedSystems: readonly ExtendedExportedSystem[]
  readonly failedSystems: readonly string[]
}

interface ExportArtifactSystem {
  readonly system: string
  readonly exportId: string
  readonly sha256: string
  readonly saltedDigest: string
  readonly exportedCount: number
  readonly artifactPath: string
  readonly records: readonly unknown[]
}

interface ExportArtifactResult {
  readonly tenantId: string
  readonly requestId: string
  readonly systems: readonly ExportArtifactSystem[]
}

type ExtendedExportInput = {
  tenantId: string
  requestId: string
  requestedBy?: string | null
  reason?: string | null
  actorTenantId?: string | null
}

type ExtendedGovernanceService = Omit<PgOssGovernanceService, 'exportTenantSystems'> & {
  exportTenantSystems(sysCtx: SystemCtx, input: ExtendedExportInput): Promise<ExtendedExportReport>
  getTenantExportArtifact(
    sysCtx: SystemCtx,
    input: { tenantId: string; requestId: string; requestedBy?: string | null; actorTenantId?: string | null },
  ): Promise<ExportArtifactResult>
}

type CreateGovFn = (opts: { db: Db; suite: PlatformAdapterSuite; exportSalt?: string; authorizeExport?: AuthorizeExportFn }) => ExtendedGovernanceService

type AdapterExport = (tenantId: string) => Promise<{
  exportedCount: number
  exportId: string
  sha256: string
  records: readonly unknown[]
}>

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

describe('FU-M-J5-B-TAIL 独立验收：L1–L7 导出工件、并发冲突、未完成脱敏、互斥、续租、授权与敏感信息治理（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ExtendedGovernanceService

  const makeGov = (extra?: { exportSalt?: string; authorizeExport?: AuthorizeExportFn }): ExtendedGovernanceService =>
    (createPgOssGovernanceService as unknown as CreateGovFn)({ db: t.db, suite, ...extra })

  const exportT = (input: ExtendedExportInput, runId: string, svc: ExtendedGovernanceService = gov) =>
    svc.exportTenantSystems({ workflowKey: 'j5.tenant.export', runId }, input)

  const fetchArtifact = (
    input: { tenantId: string; requestId: string; requestedBy?: string | null; actorTenantId?: string | null },
    runId: string,
    svc: ExtendedGovernanceService = gov,
  ) => svc.getTenantExportArtifact({ workflowKey: 'j5.tenant.export.fetch', runId }, input)

  const provision = (tenantId: string, requestId: string) =>
    gov.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId: `prov-${requestId}` }, { tenantId, requestId })

  const suspend = (tenantId: string, requestId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.suspend', runId: `sus-${requestId}` }, { tenantId, requestId, action: 'SUSPEND', reason: '测试停用' })

  const resume = (tenantId: string, requestId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.resume', runId: `res-${requestId}` }, { tenantId, requestId, action: 'RESUME', reason: '测试恢复' })

  const del = (tenantId: string, requestId: string) =>
    gov.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId: `del-${requestId}` }, { tenantId, requestId, reason: '商户注销清理' })

  const marker = (tenantId: string) => `tail-buyer-marker-${tenantId}`

  const seedBusiness = async (tenantId: string) => {
    await suite.inbox.openConversation({
      tenantId,
      channel: 'WEB',
      buyerHandle: marker(tenantId),
      idempotencyKey: `conv-tail-${tenantId}`,
    })
    await suite.analytics.recordPageView({
      tenantId,
      siteId: `site-tail-${tenantId}`,
      pathname: '/products/pump',
      visitorDailyHash: `vh_tail_${tenantId}`,
      countryCode: 'US',
    })
  }

  const exportRows = async (tenantId: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{
          system: string
          status: string
          request_id: string
          external_ref: string | null
          result: Record<string, unknown> | null
          last_error: string | null
          started_at: Date | null
        }>(
          `SELECT system, status, request_id, external_ref, result, last_error, started_at
             FROM provision_run
            WHERE tenant_id = $1 AND action = 'EXPORT' AND ($2::uuid IS NULL OR request_id = $2)
            ORDER BY system`,
          [tenantId, requestId ?? null],
        ),
      )
    ).rows

  const expectCode = async (p: Promise<unknown>, codes: string | readonly string[]): Promise<AppError> => {
    const allowed = Array.isArray(codes) ? codes : [codes]
    try {
      await p
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect(allowed).toContain((err as AppError).code)
      return err as AppError
    }
    expect.fail(`应抛 AppError(${allowed.join(' | ')})`)
  }

  const reshapeExportSteps = async (tenantId: string, opts: { minutesAgo: number; status?: 'PENDING' | 'RUNNING' }) => {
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
    const vals = Array.from({ length: 20 }, (_, i) => `('${TEN(i + 1)}','tailj5b-${i + 1}','TailJ5B ${i + 1} Ltd','测试商户','MY','lighting','1.0')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','tailj5b-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = makeGov()
    await gov.seedComponentRegistry(P)
  })

  afterAll(async () => {
    await t.close()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ---------------- L1：导出落对象存储并可按请求号取回 ----------------

  it('L1 正常导出落对象存储：每项含 artifactPath 且台账不含 records；同号重放 records 为 null，getTenantExportArtifact 可取回 9 个系统完整数据', async () => {
    const tid = TEN(1)
    expect((await provision(tid, req(1))).completed).toBe(true)
    await seedBusiness(tid)

    const r1 = await exportT({ tenantId: tid, requestId: req(2), requestedBy: STAFF }, 'l1-1')
    expect(r1.completed).toBe(true)
    expect(r1.exportedSystems).toHaveLength(9)
    for (const e of r1.exportedSystems) {
      expect(typeof e.artifactPath).toBe('string')
      expect((e.artifactPath ?? '').length).toBeGreaterThan(0)
    }

    const rows = await exportRows(tid, req(2))
    expect(rows).toHaveLength(9)
    for (const row of rows) {
      const item = r1.exportedSystems.find((x) => x.system === row.system)
      expect(row.status).toBe('SUCCEEDED')
      expect(row.result?.artifactPath).toBe(item?.artifactPath)
      expect(row.result).not.toHaveProperty('records')
      expect(json(row.result)).not.toContain(marker(tid))
    }

    // 同号重放仍保持 records: null，兼容既有契约
    const replay = await exportT({ tenantId: tid, requestId: req(2), requestedBy: STAFF }, 'l1-replay')
    expect(replay.completed).toBe(true)
    expect(replay.exportedSystems.every((e) => e.records === null)).toBe(true)
    for (const e of replay.exportedSystems) {
      const first = r1.exportedSystems.find((x) => x.system === e.system)
      expect(e.artifactPath).toBe(first?.artifactPath)
    }

    // 按请求号从对象存储取回完整 records
    const artifact = await fetchArtifact({ tenantId: tid, requestId: req(2), requestedBy: STAFF }, 'l1-fetch')
    expect(artifact.tenantId).toBe(tid)
    expect(artifact.requestId).toBe(req(2))
    expect(artifact.systems.map((s) => s.system).sort()).toEqual(ALL_SYSTEMS)
    for (const s of artifact.systems) {
      const first = r1.exportedSystems.find((x) => x.system === s.system)
      expect(s.exportId).toBe(first?.exportId)
      expect(s.sha256).toBe(first?.sha256)
      expect(s.saltedDigest).toMatch(HEX64)
      expect(s.artifactPath).toBe(first?.artifactPath)
      expect(s.exportedCount).toBe(s.records.length)
      expect(s.exportedCount).toBeGreaterThan(0)
    }
    expect(json(artifact.systems.find((s) => s.system === 'chatwoot')?.records)).toContain(marker(tid))
  })

  it('L1 跨租户或不存在请求号调用 getTenantExportArtifact 必须被拒', async () => {
    const a = TEN(2)
    const b = TEN(3)
    expect((await provision(a, req(10))).completed).toBe(true)
    expect((await provision(b, req(11))).completed).toBe(true)
    expect((await exportT({ tenantId: a, requestId: req(12) }, 'l1-xt')).completed).toBe(true)

    await expectCode(fetchArtifact({ tenantId: b, requestId: req(12) }, 'l1-xt-bad'), ['not_found', 'idempotency_conflict', 'invalid_state'])
    await expectCode(fetchArtifact({ tenantId: a, requestId: req(13) }, 'l1-missing'), 'not_found')
  })

  it('L1 未完成的导出调用 getTenantExportArtifact 抛 AppError invalid_state', async () => {
    const tid = TEN(4)
    expect((await provision(tid, req(20))).completed).toBe(true)
    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('umami 临时不可用'))
    const r = await exportT({ tenantId: tid, requestId: req(21) }, 'l1-half')
    vi.restoreAllMocks()
    expect(r.completed).toBe(false)

    await expectCode(fetchArtifact({ tenantId: tid, requestId: req(21) }, 'l1-half-fetch'), 'invalid_state')
  })

  // ---------------- L2：同号并发导出返回 conflict（busy: true） ----------------

  it('L2 同号并发导出：第二个并发调用抛 AppError conflict 且 details.busy === true，不抛原始库错误，第一个正常完成', async () => {
    const tid = TEN(5)
    expect((await provision(tid, req(30))).completed).toBe(true)
    await seedBusiness(tid)

    let secondErr: unknown = null
    const fired = duringLogtoExport(async () => {
      try {
        await exportT({ tenantId: tid, requestId: req(31) }, 'l2-concurrent-2')
      } catch (err) {
        secondErr = err
      }
    })

    const r1 = await exportT({ tenantId: tid, requestId: req(31) }, 'l2-concurrent-1')
    expect(fired()).toBe(true)
    expect(r1.completed).toBe(true)
    expect(r1.failedSystems).toEqual([])
    expect(secondErr).toBeInstanceOf(AppError)
    expect((secondErr as AppError).code).toBe('conflict')
    expect(((secondErr as AppError).details as Record<string, unknown> | undefined)?.busy).toBe(true)
  })

  // ---------------- L3：未完成时不返回 records ----------------

  it('L3 某系统导出失败导致 completed:false 时，其余已成功系统的 records 必须全部为 null', async () => {
    const tid = TEN(6)
    expect((await provision(tid, req(40))).completed).toBe(true)
    await seedBusiness(tid)

    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error('umami 导出失败'))
    const r = await exportT({ tenantId: tid, requestId: req(41) }, 'l3-fail')
    vi.restoreAllMocks()

    expect(r.completed).toBe(false)
    expect(r.failedSystems).toEqual(['umami'])
    expect(r.exportedSystems).toHaveLength(8)
    expect(r.exportedSystems.every((e) => e.records === null)).toBe(true)
  })

  it('L3 导出中途因租约过期被删除插队导致收尾 completed:false 时，所有系统的 records 必须全部为 null', async () => {
    const tid = TEN(7)
    expect((await provision(tid, req(50))).completed).toBe(true)
    await seedBusiness(tid)

    const delBox: { value: { completed: boolean } | null } = { value: null }
    duringLogtoExport(async () => {
      await reshapeExportSteps(tid, { minutesAgo: 16, status: 'RUNNING' })
      delBox.value = await del(tid, req(51))
    })

    const r = await exportT({ tenantId: tid, requestId: req(52) }, 'l3-race-del')
    expect(delBox.value).not.toBeNull()
    expect(delBox.value?.completed).toBe(true)
    expect(r.completed).toBe(false)
    expect(r.exportedSystems.every((e) => e.records === null)).toBe(true)
  })

  // ---------------- L4：导出与开户/恢复双向互斥 ----------------

  it('L4 存在进行中的 PROVISION（租约内 RUNNING）时调用 exportTenantSystems 抛 invalid_state 且不写 EXPORT 行', async () => {
    const tid = TEN(8)
    let exportErr: unknown = null
    const origProv = suite.auth.provisionTenant.bind(suite.auth)
    vi.spyOn(suite.auth, 'provisionTenant').mockImplementationOnce(async (tId, idemKey) => {
      try {
        await exportT({ tenantId: tid, requestId: req(61) }, 'l4-during-prov')
      } catch (err) {
        exportErr = err
      }
      return origProv(tId, idemKey)
    })

    const prov = await provision(tid, req(60))
    expect(prov.completed).toBe(true)
    expect(exportErr).toBeInstanceOf(AppError)
    expect((exportErr as AppError).code).toBe('invalid_state')
    expect(await exportRows(tid)).toEqual([])
  })

  it('L4 存在进行中的 RESUME（租约内 RUNNING）时调用 exportTenantSystems 抛 invalid_state 且不写 EXPORT 行', async () => {
    const tid = TEN(9)
    expect((await provision(tid, req(70))).completed).toBe(true)
    expect((await suspend(tid, req(71))).completed).toBe(true)

    let exportErr: unknown = null
    const origProvision = suite.auth.provisionTenant.bind(suite.auth)
    vi.spyOn(suite.auth, 'provisionTenant').mockImplementationOnce(async (tId, idemKey) => {
      try {
        await exportT({ tenantId: tid, requestId: req(73) }, 'l4-during-resume')
      } catch (err) {
        exportErr = err
      }
      return origProvision(tId, idemKey)
    })

    const res = await resume(tid, req(72))
    expect(res.completed).toBe(true)
    expect(exportErr).toBeInstanceOf(AppError)
    expect((exportErr as AppError).code).toBe('invalid_state')
    expect(await exportRows(tid)).toEqual([])
  })

  it('L4 存在进行中的 EXPORT（PENDING 或租约内 RUNNING）时调用 provisionTenantSystems 或 RESUME 抛 invalid_state', async () => {
    const tid = TEN(10)
    expect((await provision(tid, req(80))).completed).toBe(true)
    expect((await suspend(tid, req(81))).completed).toBe(true)

    const errors: unknown[] = []
    duringLogtoExport(async () => {
      for (const action of [() => provision(tid, req(82)), () => resume(tid, req(83))]) {
        try {
          await action()
          errors.push('RUNNING 期间未被拒绝')
        } catch (err) {
          errors.push(err)
        }
      }
      await reshapeExportSteps(tid, { minutesAgo: 0, status: 'PENDING' })
      for (const action of [() => provision(tid, req(84)), () => resume(tid, req(85))]) {
        try {
          await action()
          errors.push('PENDING 期间未被拒绝')
        } catch (err) {
          errors.push(err)
        }
      }
      await reshapeExportSteps(tid, { minutesAgo: 0, status: 'RUNNING' })
    })

    const r = await exportT({ tenantId: tid, requestId: req(86) }, 'l4-block-prov-resume')
    expect(r.completed).toBe(true)
    expect(errors).toHaveLength(4)
    for (const err of errors) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_state')
    }
  })

  // ---------------- L5：按步骤续租 ----------------

  it('L5 按步骤续租：起步仅建第 1 个系统 RUNNING，轮到后续系统执行时再建行并置 RUNNING 获取最新 started_at，最终全部 SUCCEEDED', async () => {
    const tid = TEN(11)
    expect((await provision(tid, req(90))).completed).toBe(true)
    await seedBusiness(tid)

    let snapshotAtFirst: { system: string; status: string; started_at: Date | null }[] = []
    const umamiBox: { value: { status: string; started_at: Date | null } | null } = { value: null }

    duringLogtoExport(async () => {
      const rows = await exportRows(tid, req(91))
      snapshotAtFirst = rows.map((r) => ({ system: r.system, status: r.status, started_at: r.started_at }))
    })

    const origUmami = suite.analytics.exportTenantData.bind(suite.analytics) as unknown as AdapterExport
    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockImplementationOnce(async (tId: string) => {
      const rows = await exportRows(tid, req(91))
      const u = rows.find((x) => x.system === 'umami')
      umamiBox.value = u ? { status: u.status, started_at: u.started_at } : null
      return origUmami(tId)
    })

    const r = await exportT({ tenantId: tid, requestId: req(91) }, 'l5-step-lease')
    expect(r.completed).toBe(true)

    expect(snapshotAtFirst).toHaveLength(1)
    const logtoAtFirst = snapshotAtFirst[0]
    expect(logtoAtFirst?.system).toBe('logto')
    expect(logtoAtFirst?.status).toBe('RUNNING')
    expect(logtoAtFirst?.started_at).not.toBeNull()

    expect(umamiBox.value).not.toBeNull()
    expect(umamiBox.value?.status).toBe('RUNNING')
    expect(umamiBox.value?.started_at).not.toBeNull()
    const logtoStartedMs = logtoAtFirst?.started_at?.getTime() ?? Number.POSITIVE_INFINITY
    const umamiStartedMs = umamiBox.value?.started_at?.getTime() ?? -1
    expect(umamiStartedMs).toBeGreaterThanOrEqual(logtoStartedMs)

    const finalRows = await exportRows(tid, req(91))
    expect(finalRows).toHaveLength(9)
    expect(finalRows.every((x) => x.status === 'SUCCEEDED')).toBe(true)
  })

  // ---------------- L6：入口授权与审计记 requestedBy ----------------

  it('L6 actorTenantId 与 tenantId 不一致时，exportTenantSystems 与 getTenantExportArtifact 均抛 forbidden 且不写 provision_run 行', async () => {
    const tid = TEN(12)
    const other = TEN(13)
    expect((await provision(tid, req(100))).completed).toBe(true)

    await expectCode(exportT({ tenantId: tid, requestId: req(101), requestedBy: STAFF, actorTenantId: other }, 'l6-mismatch-exp'), 'forbidden')
    expect(await exportRows(tid)).toEqual([])

    const ok = await exportT({ tenantId: tid, requestId: req(102), requestedBy: STAFF, actorTenantId: tid }, 'l6-match-exp')
    expect(ok.completed).toBe(true)

    await expectCode(fetchArtifact({ tenantId: tid, requestId: req(102), requestedBy: STAFF, actorTenantId: other }, 'l6-mismatch-fetch'), 'forbidden')
    const art = await fetchArtifact({ tenantId: tid, requestId: req(102), requestedBy: STAFF, actorTenantId: tid }, 'l6-match-fetch')
    expect(art.systems).toHaveLength(9)
  })

  it('L6 自定义 authorizeExport 钩子拒绝时，exportTenantSystems 与 getTenantExportArtifact 均抛 forbidden', async () => {
    const tid = TEN(14)
    expect((await provision(tid, req(110))).completed).toBe(true)

    const seen: { tenantId: string; requestedBy: string | null; actorTenantId?: string | null; action: string }[] = []
    let blockAction: 'EXPORT' | 'FETCH_EXPORT' | null = 'EXPORT'
    const guardedGov = makeGov({
      authorizeExport: (ctx) => {
        seen.push({ ...ctx })
        if (blockAction === ctx.action) {
          throw new AppError('forbidden', `禁止执行 ${ctx.action}`)
        }
      },
    })

    await expectCode(exportT({ tenantId: tid, requestId: req(111), requestedBy: STAFF, actorTenantId: tid }, 'l6-hook-exp-deny', guardedGov), 'forbidden')
    expect(await exportRows(tid)).toEqual([])

    blockAction = 'FETCH_EXPORT'
    const ok = await exportT({ tenantId: tid, requestId: req(112), requestedBy: STAFF, actorTenantId: tid }, 'l6-hook-exp-ok', guardedGov)
    expect(ok.completed).toBe(true)

    await expectCode(
      fetchArtifact({ tenantId: tid, requestId: req(112), requestedBy: STAFF, actorTenantId: tid }, 'l6-hook-fetch-deny', guardedGov),
      'forbidden',
    )
    expect(seen.map((x) => x.action)).toEqual(['EXPORT', 'EXPORT', 'FETCH_EXPORT'])
    expect(seen[0]).toMatchObject({ tenantId: tid, requestedBy: STAFF, actorTenantId: tid, action: 'EXPORT' })
    expect(seen[2]).toMatchObject({ tenantId: tid, requestedBy: STAFF, actorTenantId: tid, action: 'FETCH_EXPORT' })
  })

  it('L6 空白 requestedBy 抛 invalid_input；正常导出后 audit_log.j5.tenant.exported.metadata 包含 requestedBy', async () => {
    const tid = TEN(15)
    expect((await provision(tid, req(120))).completed).toBe(true)

    await expectCode(exportT({ tenantId: tid, requestId: req(121), requestedBy: '   ' }, 'l6-blank-reqby'), 'invalid_input')
    expect(await exportRows(tid)).toEqual([])

    const ok = await exportT({ tenantId: tid, requestId: req(122), requestedBy: STAFF }, 'l6-audit-reqby')
    expect(ok.completed).toBe(true)

    const audits = (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ metadata: Record<string, unknown> }>(
          `SELECT metadata FROM audit_log WHERE tenant_id = $1 AND action = 'j5.tenant.exported' AND metadata->>'requestId' = $2`,
          [tid, req(122)],
        ),
      )
    ).rows
    expect(audits).toHaveLength(1)
    expect(audits[0]?.metadata.requestedBy).toBe(STAFF)
  })

  // ---------------- L7：加盐摘要、删除时清理导出工件与 last_error 脱敏 ----------------

  it('L7 加盐摘要：返回值与 provision_run.result 均含 64 位 hex saltedDigest，不同 exportSalt 产生不同摘要且 saltedDigest !== sha256', async () => {
    const tid = TEN(16)
    expect((await provision(tid, req(130))).completed).toBe(true)
    await seedBusiness(tid)

    const govSaltA = makeGov({ exportSalt: 'export-salt-alpha-v1' })
    const govSaltB = makeGov({ exportSalt: 'export-salt-beta-v1' })

    const rA = await exportT({ tenantId: tid, requestId: req(131) }, 'l7-salt-a', govSaltA)
    const rB = await exportT({ tenantId: tid, requestId: req(132) }, 'l7-salt-b', govSaltB)
    expect(rA.completed).toBe(true)
    expect(rB.completed).toBe(true)

    const rowsA = await exportRows(tid, req(131))
    for (const itemA of rA.exportedSystems) {
      const itemB = rB.exportedSystems.find((x) => x.system === itemA.system)
      const rowA = rowsA.find((x) => x.system === itemA.system)
      expect(itemA.saltedDigest).toMatch(HEX64)
      expect(itemB?.saltedDigest).toMatch(HEX64)
      expect(itemA.saltedDigest).not.toBe(itemA.sha256)
      expect(itemA.sha256).toBe(itemB?.sha256)
      expect(itemA.saltedDigest).not.toBe(itemB?.saltedDigest)
      expect(rowA?.result?.saltedDigest).toBe(itemA.saltedDigest)
    }
  })

  it('L7 删除租户时清理对象存储中的导出工件：deleteTenantSystems 完成后 getTenantExportArtifact 失败且 storage.hasAnyTenantData 为 false', async () => {
    const tid = TEN(17)
    expect((await provision(tid, req(140))).completed).toBe(true)
    await seedBusiness(tid)

    const r = await exportT({ tenantId: tid, requestId: req(141) }, 'l7-del-exp')
    expect(r.completed).toBe(true)
    expect(await suite.storage.hasAnyTenantData(tid)).toBe(true)
    const beforeDel = await fetchArtifact({ tenantId: tid, requestId: req(141) }, 'l7-del-fetch-before')
    expect(beforeDel.systems).toHaveLength(9)

    const d = await del(tid, req(142))
    expect(d.completed).toBe(true)
    expect(await suite.storage.hasAnyTenantData(tid)).toBe(false)
    await expectCode(fetchArtifact({ tenantId: tid, requestId: req(141) }, 'l7-del-fetch-after'), ['invalid_state', 'not_found'])
  })

  it('L7 last_error 脱敏：适配器报错含 Bearer、带密码 URL、邮箱与假密钥时，provision_run.last_error 不含明文敏感信息，保留普通说明且长度 ≤ 240', async () => {
    const tid = TEN(18)
    expect((await provision(tid, req(150))).completed).toBe(true)

    // 用拼接构造假凭据，避免源码出现连续明文字面量触发密钥扫描误报
    const fakeBearer = ['Bearer', ` ${['eyJ', 'hbGciOiJIUzI1NiJ9'].join('')}.payloadToken.sigPart99`].join('')
    const fakeCredUrl = ['https://', 'admin', ':', 'SecretPass99', '@db.internal/x'].join('')
    const fakeEmail = ['ceo', '@', 'factory.example'].join('')
    const fakeApiKey = ['sk', 'live', 'abcdef1234567890'].join('_')
    const longTail = 'x'.repeat(300)
    const rawMsg = `导出超时 auth=${fakeBearer} url=${fakeCredUrl} contact=${fakeEmail} key=${fakeApiKey} detail=${longTail}`

    vi.spyOn(suite.analytics as unknown as { exportTenantData: AdapterExport }, 'exportTenantData').mockRejectedValueOnce(new Error(rawMsg))
    const r = await exportT({ tenantId: tid, requestId: req(151) }, 'l7-sanitize')
    vi.restoreAllMocks()

    expect(r.completed).toBe(false)
    const rows = await exportRows(tid, req(151))
    const umamiRow = rows.find((x) => x.system === 'umami')
    expect(umamiRow?.status).toBe('FAILED')
    const sanitized = umamiRow?.last_error ?? ''
    expect(sanitized.length).toBeGreaterThan(0)
    expect(sanitized.length).toBeLessThanOrEqual(240)
    expect(sanitized).toContain('导出超时')
    expect(sanitized).not.toContain('eyJhbGci')
    expect(sanitized).not.toContain('SecretPass99')
    expect(sanitized).not.toContain(fakeEmail)
    expect(sanitized).not.toContain(fakeApiKey)
  })
})
