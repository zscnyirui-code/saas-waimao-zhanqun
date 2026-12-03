// FIX-M-J5-C 第二轮独立验收测试（非实现方编写，J2-03）：对应安全复核后的 R1–R6。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；
// 9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 目标行为（协调方第二轮约定）：
// - R1 因外部调用超时记 FAILED 的开户/恢复步骤，在 15 分钟租约内仍算“进行中”、挡住删除（invalid_state，不调 purge、不留 DELETE 步骤）；
//      超租约后删除可完成，删除前外部数据已清；迟到的外部调用放行后，删除墓碑仍拒绝再开户。普通失败（适配器抛错）不挡删除。
// - R2 tenantId / requestId 只接受标准 8-4-4-4-12 写法（大小写、前后空白可规范化）；去连字符、花括号等写法一律 invalid_input，不留步骤、不调外部。
// - R3 外部返回的编号已映射在别的租户名下：该系统 FAILED，写 j5.tenant.cross_tenant_external_id 审计（不含对方租户编号），其余系统照常，不抛错。
// - R4 恢复时外部返回的编号与已有映射不同：进 failedSystems、写 orphan_detected、映射不动；无映射系统恢复时沿用最近一次 PROVISION 步骤的幂等键。
// - R5 同号停用并发进入不抛 idempotency_conflict；R6 停用收尾时映射已被置 DELETED 不抛错、不改回。
// 构造并发用适配器 mock（在 A 的外部调用里跑完 B）；超租约与“映射已删除”用表属主 t.admin 临时关触发器构造。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c6${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c6`
const STAFF = 'e8d00000-2222-4000-8000-000000000009'
const req = (n: number) => `a8d00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 第二轮独立验收核验' }
const TENANT_COUNT = 40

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

type GovOpts = Parameters<typeof createPgOssGovernanceService>[0]

interface StepRow {
  id: string
  system: string
  status: string
  attempts: number
  idempotency_key: string
  external_ref: string | null
  last_error: string | null
}

// 同一个 uuid 的非标准写法（PostgreSQL 视为相等，但字符串不同）
const nonCanonical = (u: string) => [u.replace(/-/g, ''), `{${u}}`, `${u.slice(0, 8)}${u.slice(9, 13)}-${u.slice(14)}`]

describe('FIX-M-J5-C 第二轮：超时失败仍挡删除、只收标准 uuid、跨租户外部编号、恢复孤儿与幂等键、同号停用并发、停用收尾遇已删除映射（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  const makeGov = (opts: GovOpts) => createPgOssGovernanceService(opts)

  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const mappingStatuses = async (tenantId: string) => Object.fromEntries((await liveMappings(tenantId)).map((m) => [m.system, m.status]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))
  const auditRows = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ metadata: Record<string, unknown> | null }>(`SELECT metadata FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
      )
    ).rows
  const auditCount = async (tenantId: string, action: string) => (await auditRows(tenantId, action)).length
  const steps = async (tenantId: string, action: string, system?: string, requestId?: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<StepRow>(
          `SELECT id, system, status, attempts, idempotency_key, external_ref, last_error
             FROM provision_run
            WHERE tenant_id = $1 AND action = $2 AND ($3::text IS NULL OR system = $3) AND ($4::uuid IS NULL OR request_id = $4)
            ORDER BY created_at, system`,
          [tenantId, action, system ?? null, requestId ?? null],
        ),
      )
    ).rows
  const allRowsForTenant = async (tenantId: string) =>
    (await t.db.asPlatform(P, (tx) => tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM provision_run WHERE tenant_id = $1`, [tenantId]))).rows[0]?.c ??
    -1
  const rowsForRequest = async (requestId: string) =>
    (await t.db.asPlatform(P, (tx) => tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM provision_run WHERE request_id = $1`, [requestId]))).rows[0]?.c ??
    -1

  const provision = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const del = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const suspend = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'SUSPEND', reason: '欠费冻结' })
  const resume = (tenantId: string, requestId: string, runId: string, g = gov) =>
    g.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action: 'RESUME' })
  const reconcile = (tenantId: string, requestId: string, runId: string) =>
    gov.reconcileTenantSystems({ workflowKey: 'j5.tenant.reconcile', runId }, { tenantId, requestId })
  const abandon = (tenantId: string, requestId: string) => gov.abandonStaleSteps(P, { tenantId, requestId, action: 'PROVISION', reason: '运营收尾核验' })

  const spyAll = (method: 'provisionTenant' | 'suspendTenant' | 'purgeTenantData') =>
    SYSTEM_ADAPTERS.map(([key, pick]) => [key, vi.spyOn(pick(suite), method)] as const)
  const totalCalls = (spies: readonly (readonly [string, { mock: { calls: unknown[] } }])[]) => spies.reduce((n, [, s]) => n + s.mock.calls.length, 0)
  const settle = <T>(p: Promise<T>) =>
    p.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )

  // 表属主临时关触发器，把本租户某动作某些状态步骤的开始时间改到 minutesAgo 分钟前
  const ageSteps = async (tenantId: string, action: string, minutesAgo: number) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes',
             finished_at = CASE WHEN finished_at IS NULL THEN NULL ELSE now() - interval '${minutesAgo} minutes' END,
             updated_at = now() - interval '${minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = '${action}' AND status IN ('RUNNING', 'FAILED');
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ age_s: number }>(
        `SELECT extract(epoch FROM (now() - started_at))::float8 AS age_s FROM provision_run
          WHERE tenant_id = $1 AND action = $2 AND status IN ('RUNNING', 'FAILED')`,
        [tenantId, action],
      ),
    )
    expect(r.rows.length).toBeGreaterThan(0)
    for (const row of r.rows) expect(row.age_s).toBeGreaterThan((minutesAgo - 1) * 60)
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from(
      { length: TENANT_COUNT },
      (_, i) => `('${TEN(i + 1)}','fixj5c2-${i + 1}','FixJ5 C2 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`,
    ).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5c2-staff@platform.example','运维',now());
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

  // ================================================================ R1 超时失败的开户在租约内仍挡删除

  it('R1 umami 开户外部调用挂起超时：步骤 FAILED 含“超时”；随即新 requestId 删除抛 invalid_state、不调 purge、不留 DELETE 步骤；超租约后删除完成且外部数据全清；放行迟到调用后再开户仍被拒', async () => {
    const tid = TEN(1)
    const g = makeGov({ db: t.db, suite, externalCallTimeoutMs: 300 })
    let release: (v: { externalOrgId: string }) => void = () => {}
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(
      () =>
        new Promise<{ externalOrgId: string }>((resolve) => {
          release = resolve
        }),
    )
    const p = await provision(tid, req(1), 'r1-p', g)
    expect(p.completed).toBe(false)
    const umami = (await steps(tid, 'PROVISION', 'umami'))[0]
    expect(umami?.status).toBe('FAILED')
    expect(umami?.last_error ?? '').toContain('超时')
    vi.restoreAllMocks()

    // 租约内：删除被挡（重放两次）
    const purgeSpies = spyAll('purgeTenantData')
    for (let i = 0; i < 2; i++) {
      const d = await settle(del(tid, req(2), `r1-d-${i}`))
      expect(d.ok).toBe(false)
      if (!d.ok) {
        expect(d.error).toBeInstanceOf(AppError)
        expect(d.error).toMatchObject({ code: 'invalid_state' })
      }
    }
    expect(totalCalls(purgeSpies)).toBe(0)
    expect(await steps(tid, 'DELETE')).toEqual([])
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(0)

    // 超租约：删除可完成，删除前外部数据被清
    await ageSteps(tid, 'PROVISION', 16)
    const d = await del(tid, req(3), 'r1-d-late')
    expect(d.failedSystems).toEqual([])
    expect(d.completed).toBe(true)
    expect(await presence(tid)).toEqual(noData())
    expect(await liveMappings(tid)).toEqual([])
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)

    // 迟到的外部调用放行：之后任何开户都被墓碑拒绝，不调外部、不复活映射
    release({ externalOrgId: `umami-late-${tid}` })
    await new Promise((r) => setTimeout(r, 20))
    const provSpies = spyAll('provisionTenant')
    for (const r of [req(1), req(4)]) {
      await expect(provision(tid, r, `r1-reprov-${r.slice(-2)}`)).rejects.toMatchObject({ code: 'invalid_state' })
    }
    expect(totalCalls(provSpies)).toBe(0)
    expect(await liveMappings(tid)).toEqual([])
  }, 20_000)

  it('R1 超时的 FAILED 步骤在 14 分钟前（仍在租约内）照样挡删除；跨租户：别的租户的超时步骤不挡本租户删除', async () => {
    const tid = TEN(2)
    const other = TEN(3)
    const g = makeGov({ db: t.db, suite, externalCallTimeoutMs: 300 })
    for (const [x, n] of [
      [tid, 5],
      [other, 6],
    ] as const) {
      vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(() => new Promise<{ externalOrgId: string }>(() => {}))
      expect((await provision(x, req(n), `r1b-p-${n}`, g)).completed).toBe(false)
      vi.restoreAllMocks()
    }
    await ageSteps(tid, 'PROVISION', 14)
    await expect(del(tid, req(7), 'r1b-d')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(await steps(tid, 'DELETE')).toEqual([])

    // 别的租户的超时步骤只挡别的租户：先把本租户的超租约，本租户删除完成，other 仍被挡
    await ageSteps(tid, 'PROVISION', 16)
    expect((await del(tid, req(8), 'r1b-d2')).completed).toBe(true)
    await expect(del(other, req(9), 'r1b-do')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(await steps(other, 'DELETE')).toEqual([])
  }, 20_000)

  it('R1 对照：适配器直接抛错的普通失败（非超时）不挡删除，新 requestId 删除立即 completed:true', async () => {
    const tid = TEN(4)
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
      throw new Error('模拟外部 500')
    })
    const p = await provision(tid, req(10), 'r1c-p')
    expect(p.completed).toBe(false)
    const umami = (await steps(tid, 'PROVISION', 'umami'))[0]
    expect(umami?.status).toBe('FAILED')
    expect(umami?.last_error ?? '').not.toContain('超时')
    vi.restoreAllMocks()
    const d = await del(tid, req(11), 'r1c-d')
    expect(d.completed).toBe(true)
    expect(await presence(tid)).toEqual(noData())
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
  })

  // ================================================================ R2 只收标准 uuid

  it('R2 requestId 用同一 uuid 的非标准写法（去连字符、花括号、连字符错位）：开户、停用、恢复、删除、对账、放弃一律 invalid_input，不留步骤、不调外部', async () => {
    const tid = TEN(5)
    expect((await provision(tid, req(20), 'r2-p')).completed).toBe(true)
    const before = await allRowsForTenant(tid)
    const r = req(21)
    const provSpies = spyAll('provisionTenant')
    const suspSpies = spyAll('suspendTenant')
    const purgeSpies = spyAll('purgeTenantData')
    for (const bad of nonCanonical(r)) {
      const ops: readonly (readonly [string, () => Promise<unknown>])[] = [
        ['provision', () => provision(tid, bad, 'r2-bad-p')],
        ['suspend', () => suspend(tid, bad, 'r2-bad-s')],
        ['resume', () => resume(tid, bad, 'r2-bad-r')],
        ['delete', () => del(tid, bad, 'r2-bad-d')],
        ['reconcile', () => reconcile(tid, bad, 'r2-bad-c')],
        ['abandon', () => abandon(tid, bad)],
      ]
      for (const [name, op] of ops) {
        const out = await settle(op())
        expect({ name, bad, ok: out.ok }).toEqual({ name, bad, ok: false })
        if (!out.ok) {
          expect(out.error).toBeInstanceOf(AppError)
          expect({ name, bad, code: (out.error as { code?: unknown }).code }).toEqual({ name, bad, code: 'invalid_input' })
        }
      }
    }
    expect(totalCalls(provSpies) + totalCalls(suspSpies) + totalCalls(purgeSpies)).toBe(0)
    expect(await rowsForRequest(r)).toBe(0)
    expect(await allRowsForTenant(tid)).toBe(before)
    expect(await mappingStatuses(tid)).toEqual(allStatus('ACTIVE'))
    expect(await auditCount(tid, 'j5.tenant.reconciled')).toBe(0)
  })

  it('R2 tenantId 用非标准写法：开户、停用、恢复、删除、对账、放弃一律 invalid_input，该租户不留任何步骤、不调外部', async () => {
    const tid = TEN(6)
    const provSpies = spyAll('provisionTenant')
    const suspSpies = spyAll('suspendTenant')
    const purgeSpies = spyAll('purgeTenantData')
    let n = 30
    for (const bad of nonCanonical(tid)) {
      const ops: readonly (readonly [string, () => Promise<unknown>])[] = [
        ['provision', () => provision(bad, req(n), 'r2t-p')],
        ['suspend', () => suspend(bad, req(n + 1), 'r2t-s')],
        ['resume', () => resume(bad, req(n + 2), 'r2t-r')],
        ['delete', () => del(bad, req(n + 3), 'r2t-d')],
        ['reconcile', () => reconcile(bad, req(n + 4), 'r2t-c')],
        ['abandon', () => abandon(bad, req(n + 5))],
      ]
      n += 6
      for (const [name, op] of ops) {
        const out = await settle(op())
        expect({ name, bad, ok: out.ok }).toEqual({ name, bad, ok: false })
        if (!out.ok) expect({ name, bad, code: (out.error as { code?: unknown }).code }).toEqual({ name, bad, code: 'invalid_input' })
      }
    }
    expect(totalCalls(provSpies) + totalCalls(suspSpies) + totalCalls(purgeSpies)).toBe(0)
    expect(await allRowsForTenant(tid)).toBe(0)
    expect(await liveMappings(tid)).toEqual([])
  })

  it('R2 大写与前后空白仍按同一请求处理：开户、停用、删除各自审计只一条，重放不再调外部', async () => {
    const tid = TEN(7)
    const variants = (u: string) => [u, `  ${u.toUpperCase()}  `, `\t${u}\n`, u.toUpperCase()]
    const provSpies = spyAll('provisionTenant')
    for (const [i, tv] of variants(tid).entries()) {
      const rv = variants(req(60))[i] ?? req(60)
      expect((await provision(tv, rv, `r2c-p-${i}`)).completed).toBe(true)
    }
    expect(totalCalls(provSpies)).toBe(ALL_SYSTEMS.length)
    for (const c of provSpies.flatMap(([, s]) => s.mock.calls)) expect(c[0]).toBe(tid)
    expect(await auditCount(tid, 'j5.tenant.provisioned')).toBe(1)

    const suspSpies = spyAll('suspendTenant')
    for (const [i, tv] of variants(tid).entries()) {
      expect((await suspend(tv, variants(req(61))[i] ?? req(61), `r2c-s-${i}`)).completed).toBe(true)
    }
    expect(totalCalls(suspSpies)).toBe(ALL_SYSTEMS.length)
    expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)

    for (const [i, tv] of variants(tid).entries()) {
      expect((await del(tv, variants(req(62))[i] ?? req(62), `r2c-d-${i}`)).completed).toBe(true)
    }
    expect(await auditCount(tid, 'j5.tenant.deleted')).toBe(1)
    expect(await steps(tid, 'DELETE').then((r) => r.length)).toBe(ALL_SYSTEMS.length)
    expect(await presence(tid)).toEqual(noData())
  })

  // ================================================================ R3 外部编号已属于别的租户

  it('R3 外部返回的编号已映射在别的租户名下：该系统 FAILED，写一条 cross_tenant_external_id 审计（含 system/externalId/requestId，不含对方租户编号），其余 8 个系统成功、不抛错；原租户映射不变；之后删除本租户不被挡', async () => {
    const owner = TEN(8)
    const intruder = TEN(9)
    expect((await provision(owner, req(70), 'r3-owner')).completed).toBe(true)
    const ownerBefore = (await liveMappings(owner)).find((m) => m.system === 'umami')
    expect(ownerBefore).toBeDefined()
    const stolen = ownerBefore?.externalId ?? 'missing'
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: stolen }))

    const out = await settle(provision(intruder, req(71), 'r3-intruder'))
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.value.completed).toBe(false)
      expect(out.value.steps.map((s) => `${s.system}:${s.status}`).sort()).toEqual(ALL_SYSTEMS.map((k) => `${k}:${k === 'umami' ? 'FAILED' : 'SUCCEEDED'}`))
    }
    expect((await steps(intruder, 'PROVISION', 'umami'))[0]?.status).toBe('FAILED')
    expect(await mappingStatuses(intruder)).toEqual(Object.fromEntries(ALL_SYSTEMS.filter((k) => k !== 'umami').map((k) => [k, 'ACTIVE'])))

    const audits = await auditRows(intruder, 'j5.tenant.cross_tenant_external_id')
    expect(audits.length).toBe(1)
    expect(audits[0]?.metadata).toMatchObject({ system: 'umami', externalId: stolen, requestId: req(71) })
    // builtin 的外部编号本身形如 umami-org-<租户编号>，所以只核对 externalId 以外的字段不带对方租户编号
    const { externalId: _ext, ...restMeta } = (audits[0]?.metadata ?? {}) as Record<string, unknown>
    expect(JSON.stringify(restMeta)).not.toContain(owner)
    expect(await auditCount(owner, 'j5.tenant.cross_tenant_external_id')).toBe(0)

    const ownerAfter = (await liveMappings(owner)).find((m) => m.system === 'umami')
    expect({ id: ownerAfter?.id, externalId: ownerAfter?.externalId, status: ownerAfter?.status, lastRunId: ownerAfter?.lastRunId }).toEqual({
      id: ownerBefore?.id,
      externalId: stolen,
      status: 'ACTIVE',
      lastRunId: ownerBefore?.lastRunId,
    })
    vi.restoreAllMocks()

    // 该步骤已是终态 FAILED：删除本租户不被挡；对方租户数据不受影响
    const d = await del(intruder, req(72), 'r3-del')
    expect(d.completed).toBe(true)
    expect(await presence(intruder)).toEqual(noData())
    expect(await mappingStatuses(owner)).toEqual(allStatus('ACTIVE'))
    expect(await suite.analytics.hasAnyTenantData(owner)).toBe(true)
  })

  // ================================================================ R4 恢复时的孤儿检测与幂等键

  it('R4 恢复时 umami 外部返回与已有映射不同的编号：umami 进 failedSystems、写 orphan_detected，映射仍 SUSPENDED 且 external_id 不变，completed:false', async () => {
    const tid = TEN(10)
    expect((await provision(tid, req(80), 'r4-p')).completed).toBe(true)
    expect((await suspend(tid, req(81), 'r4-s')).completed).toBe(true)
    const before = (await liveMappings(tid)).find((m) => m.system === 'umami')
    const orphan = `umami-resume-orphan-${tid}`
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: orphan }))

    const out = await settle(resume(tid, req(82), 'r4-r'))
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.value.completed).toBe(false)
      expect(out.value.failedSystems).toEqual(['umami'])
    }
    const after = (await liveMappings(tid)).find((m) => m.system === 'umami')
    expect({ status: after?.status, externalId: after?.externalId, lastRunId: after?.lastRunId }).toEqual({
      status: 'SUSPENDED',
      externalId: before?.externalId,
      lastRunId: before?.lastRunId,
    })
    expect(await mappingStatuses(tid)).toEqual({ ...allStatus('ACTIVE'), umami: 'SUSPENDED' })
    const audits = await auditRows(tid, 'j5.tenant.orphan_detected')
    expect(audits.length).toBe(1)
    expect(audits[0]?.metadata).toMatchObject({ system: 'umami', orphanExternalId: orphan, existingExternalId: before?.externalId, requestId: req(82) })
    expect(await auditCount(tid, 'j5.tenant.resumed')).toBe(0)
  })

  it('R4 没有映射但停用成功过的 umami：恢复时 provisionTenant 收到的幂等键等于它最近一次 PROVISION 步骤的幂等键', async () => {
    const tid = TEN(11)
    // 两次开户都让 umami 外部失败（未建对象），最近一次 PROVISION 步骤是第二次的
    for (const [i, r] of [req(83), req(84)].entries()) {
      vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => {
        throw new Error('模拟 umami 外部失败')
      })
      expect((await provision(tid, r, `r4k-p-${i}`)).completed).toBe(false)
      vi.restoreAllMocks()
    }
    const provSteps = await steps(tid, 'PROVISION', 'umami')
    expect(provSteps.length).toBe(2)
    const latestKey = (await steps(tid, 'PROVISION', 'umami', req(84)))[0]?.idempotency_key
    const olderKey = (await steps(tid, 'PROVISION', 'umami', req(83)))[0]?.idempotency_key
    expect(latestKey).toBeDefined()
    expect(latestKey).not.toBe(olderKey)

    expect((await suspend(tid, req(85), 'r4k-s')).completed).toBe(true)
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)

    const spy = vi.spyOn(suite.analytics, 'provisionTenant')
    const rs = await resume(tid, req(86), 'r4k-r')
    expect(rs.completed).toBe(true)
    expect(rs.updatedSystems).toContain('umami')
    expect(spy.mock.calls.map((c) => c[1])).toEqual([latestKey])
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
  })

  // ================================================================ R5 同号停用并发进入

  for (const [n, sys, pick] of [
    [12, 'logto', (s: PlatformAdapterSuite) => s.auth],
    [13, 'umami', (s: PlatformAdapterSuite) => s.analytics],
  ] as const) {
    it(`R5 同号停用并发：在 A 的 ${sys} suspendTenant 中跑同号 B → 不抛 idempotency_conflict，B 完成，A 的 ${sys} 进 failedSystems；映射全 SUSPENDED、审计一条`, async () => {
      const tid = TEN(n)
      const r = req(90 + n)
      expect((await provision(tid, req(100 + n), `r5-p-${n}`)).completed).toBe(true)
      let bOut: Awaited<ReturnType<typeof suspend>> | undefined
      let bErr: unknown
      vi.spyOn(pick(suite), 'suspendTenant').mockImplementationOnce(async () => {
        try {
          bOut = await suspend(tid, r, `r5-b-${n}`)
        } catch (err) {
          bErr = err
        }
      })
      const aOut = await settle(suspend(tid, r, `r5-a-${n}`))
      expect(bErr).toBeUndefined()
      expect(bOut?.completed).toBe(true)
      expect(bOut?.failedSystems).toEqual([])
      expect(aOut.ok).toBe(true)
      if (aOut.ok) {
        expect(aOut.value.completed).toBe(false)
        expect(aOut.value.failedSystems).toContain(sys)
      }
      expect(await mappingStatuses(tid)).toEqual(allStatus('SUSPENDED'))
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)
      for (let i = 0; i < 2; i++) expect((await suspend(tid, r, `r5-replay-${n}-${i}`)).completed).toBe(true)
      expect(await auditCount(tid, 'j5.tenant.suspended')).toBe(1)
    })
  }

  // ================================================================ R6 停用收尾时映射已被置 DELETED

  it('R6 停用收尾时 umami 映射已被置 DELETED（表属主关触发器构造）：停用不抛错，不把 DELETED 改回 SUSPENDED，其余系统照常 SUSPENDED', async () => {
    const tid = TEN(14)
    expect((await provision(tid, req(110), 'r6-p')).completed).toBe(true)
    const umamiMap = (await liveMappings(tid)).find((m) => m.system === 'umami')
    expect(umamiMap).toBeDefined()
    vi.spyOn(suite.analytics, 'suspendTenant').mockImplementationOnce(async () => {
      await t.admin.exec(`ALTER TABLE ext_tenant_map DISABLE TRIGGER ext_tenant_map_guard;
        SET ROLE app_platform;
        UPDATE ext_tenant_map SET status = 'DELETED', deleted_at = now(), suspended_at = NULL WHERE id = '${umamiMap?.id}';
        RESET ROLE;
        ALTER TABLE ext_tenant_map ENABLE TRIGGER ext_tenant_map_guard;`)
    })
    const out = await settle(suspend(tid, req(111), 'r6-s'))
    expect(out.ok).toBe(true)
    const row = (await gov.listTenantMappings(P, tid)).find((m) => m.id === umamiMap?.id)
    expect(row?.status).toBe('DELETED')
    expect(row?.lastRunId).toBe(umamiMap?.lastRunId)
    expect(await mappingStatuses(tid)).toEqual(Object.fromEntries(ALL_SYSTEMS.filter((k) => k !== 'umami').map((k) => [k, 'SUSPENDED'])))
    // 重放同样不抛错、不复活
    expect((await settle(suspend(tid, req(111), 'r6-s2'))).ok).toBe(true)
    expect((await gov.listTenantMappings(P, tid)).find((m) => m.id === umamiMap?.id)?.status).toBe('DELETED')
  })
})
