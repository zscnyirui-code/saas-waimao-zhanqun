// FIX-M-J5-C 安全预审变异 / 回归测试（非实现方编写，J2-03）：针对实现提交 0bf1e76 的预审发现 M1、M2（中）与 L1、L2（低）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（已有方法签名不变）：
//
// M1 结果写回按租约持有者把关（provision_run.lease_owner = '<workflowKey>:<runId>'）：
//    持有者 A 的外部调用卡住 → 步骤超过 15 分钟租约 → 持有者 B 同号重跑接手（续租，lease_owner 变为 B）。
//    之后 A 的外部调用返回（成功或失败），A 的结果写回（SUCCEEDED / FAILED / 映射）一律不得改动 B 持有的 RUNNING 行：
//    status 仍 RUNNING、lease_owner 仍是 B；A 不抛原始驱动错误（不得出现 code 'P0001' / '23505'），A 的这次结果 completed:false。
//    A 失去租约而外部返回了编号：这个编号记为孤儿——写审计 action 'j5.tenant.orphan_detected'（actor_type SYSTEM，本租户），
//    metadata 含 { requestId, system, orphanExternalId: A 拿到的编号 }（步骤行归 B，A 不写步骤行的 result）；同一编号只记 1 条。
//    B 仍持有时持有者 C 同号重跑：不调外部、该系统报 RUNNING、completed:false。B 返回后照常写 SUCCEEDED，completed:true，
//    lago 外部调用总次数 = 2（A、B）。删除（purge）同理：旧持有者的写回不覆盖新持有者持有的 RUNNING 行。
//
// M2 外部返回的编号已映射给别的租户（不论本租户该系统有没有映射）：不得当作本租户的孤儿记录。
//    该系统步骤 FAILED（同 fix-m-j5-c-ops 5d），本租户该次步骤的 result / external_ref / last_error 与本租户 audit_log（商户可读）
//    里都不得出现对方租户的外部编号；对方映射不动。
//
// L1 恢复（RESUME，当前实现对外调用的是 provisionTenant(tenantId, 幂等键)）返回的编号不得静默丢弃：
//    返回编号与该系统有效映射的编号不同、或该系统没有映射（停用过但无映射）时，记为孤儿：
//    该 RESUME 步骤 result.orphanExternalIds 含该编号，并写 'j5.tenant.orphan_detected' 审计（metadata.requestId 为恢复的 requestId）；
//    映射不改、不新建；与映射一致时不记。同号重放不重复审计、不再调外部。
//
// L2 开户、停用、恢复路径上的数据库 P0001 / 23505 不得原样外抛：要么抛 AppError（此场景为 'invalid_state'），
//    要么正常返回并把该系统报为未成功（completed:false）。稳定触发：执行中途把后面某个系统的组件改为 CANDIDATE，
//    使它的编排步骤 INSERT 被 0145 触发器拒绝（P0001）。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c7${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c7`
const USER = (n: number) => `b7c00000-1111-4000-8000-${String(n).padStart(12, '0')}`
const STAFF = 'e8e00000-2222-4000-8000-000000000009'
const req = (n: number) => `a8e00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 预审变异测试核验' }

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

const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('FIX-M-J5-C 预审：写回按租约持有者把关、别租户编号不当孤儿、恢复返回编号记孤儿、开户停用恢复不外抛原始错误（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  let govB: ReturnType<typeof createPgOssGovernanceService>
  let govC: ReturnType<typeof createPgOssGovernanceService>

  const liveMappings = async (tenantId: string) => (await gov.listTenantMappings(P, tenantId)).filter((m) => m.status !== 'DELETED')
  const auditRows = async (tenantId: string, action: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ actor_type: string; metadata: Record<string, unknown> }>(
          `SELECT actor_type, metadata FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`,
          [tenantId, action],
        ),
      )
    ).rows
  const stepOf = async (tenantId: string, action: string, system: string, requestId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ id: string; status: string; lease_owner: string | null; external_ref: string | null; last_error: string | null; result: unknown }>(
          `SELECT id, status, lease_owner, external_ref, last_error, result FROM provision_run
            WHERE tenant_id = $1 AND action = $2 AND system = $3 AND request_id = $4`,
          [tenantId, action, system, requestId],
        ),
      )
    ).rows[0]
  const resultOf = (r: unknown) => (typeof r === 'string' ? JSON.parse(r) : r) as { orphanExternalIds?: unknown[] } | null
  const setComp = (key: string, status: string) => t.db.asPlatform(P, (tx) => tx.query(`UPDATE oss_component SET status = $2 WHERE key = $1`, [key, status]))
  const provision = (g: typeof gov, tenantId: string, requestId: string, runId: string) =>
    g.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const transition = (tenantId: string, requestId: string, action: 'SUSPEND' | 'RESUME', runId: string) =>
    gov.transitionTenantSystems({ workflowKey: 'j5.tenant.transition', runId }, { tenantId, requestId, action, reason: '欠费冻结' })
  const del = (g: typeof gov, tenantId: string, requestId: string, runId: string) =>
    g.deleteTenantSystems({ workflowKey: 'j5.tenant.delete', runId }, { tenantId, requestId, reason: '商户注销，级联清理外部系统' })
  const presence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const noData = () => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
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
    const n = 20
    const tenants = Array.from(
      { length: n },
      (_, i) => `('${TEN(i + 1)}','fixj5crev-${i + 1}','FixJ5C Rev ${i + 1} Ltd','测试商户','MY','lighting','1.0')`,
    ).join(',')
    const users = Array.from({ length: n }, (_, i) => `('${USER(i + 1)}','fixj5crev-owner-${i + 1}@example.com','所有者${i + 1}',now())`).join(',')
    const members = Array.from({ length: n }, (_, i) => `('${TEN(i + 1)}','${USER(i + 1)}','OWNER')`).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${tenants};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ${users};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5crev-staff@platform.example','运维',now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES ${members};
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    govB = createPgOssGovernanceService({ db: t.db, suite })
    govC = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => {
    await t.close()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const k of ALL_SYSTEMS) await setComp(k, 'ADOPTED')
  })

  // ================================================================ M1 写回按租约持有者把关

  for (const [i, aOutcome] of (['returns', 'fails'] as const).entries()) {
    it(`M1 开户：A 的 lago 调用卡住、超租约后 B 接手；A 的调用随后${aOutcome === 'returns' ? '返回编号' : '失败'}，A 的写回不改 B 持有的 RUNNING 行、不抛原始错误${aOutcome === 'returns' ? '、A 的编号记孤儿审计' : ''}；C 同号重跑不调外部；B 返回后 completed:true，lago 共调 2 次`, async () => {
      const tid = TEN(1 + i)
      const R = req(1 + i)
      const ownerB = `j5.tenant.provision:m1-b-${i}`
      const lateId = `lago-late-a-${randomBytes(4).toString('hex')}`
      const lagoOrig = suite.billing.provisionTenant.bind(suite.billing)
      const dA = deferred<{ externalOrgId: string }>()
      const dB = deferred<void>()
      let lagoCalls = 0
      vi.spyOn(suite.billing, 'provisionTenant').mockImplementation(async (a: string, k: string) => {
        lagoCalls += 1
        if (lagoCalls === 1) return dA.promise
        if (lagoCalls === 2) {
          await dB.promise
          return lagoOrig(a, k)
        }
        return lagoOrig(a, k)
      })

      const runA = settle(provision(gov, tid, R, `m1-a-${i}`))
      await vi.waitFor(() => expect(lagoCalls).toBe(1))
      await ageRunning(tid, 'PROVISION', 16)
      const runB = settle(provision(govB, tid, R, `m1-b-${i}`))
      await vi.waitFor(() => expect(lagoCalls).toBe(2))
      expect(await stepOf(tid, 'PROVISION', 'lago', R)).toMatchObject({ status: 'RUNNING', lease_owner: ownerB })

      if (aOutcome === 'returns') dA.resolve({ externalOrgId: lateId })
      else dA.reject(new Error('模拟 A 的 lago 调用超时失败'))
      const a = await runA
      expect(describeOutcome(a)).not.toMatch(/^raw:/)
      if (a.ok) expect(a.value.completed).toBe(false)
      // A 的写回没有碰 B 持有的行
      expect(await stepOf(tid, 'PROVISION', 'lago', R)).toMatchObject({ status: 'RUNNING', lease_owner: ownerB })
      expect((await liveMappings(tid)).some((m) => m.system === 'lago')).toBe(false)
      if (aOutcome === 'returns') {
        const orphans = (await auditRows(tid, 'j5.tenant.orphan_detected')).filter((r) => r.metadata?.orphanExternalId === lateId)
        expect(orphans).toHaveLength(1)
        expect(orphans[0]?.actor_type).toBe('SYSTEM')
        expect(orphans[0]?.metadata).toMatchObject({ requestId: R, system: 'lago', orphanExternalId: lateId })
      }

      // C 在 B 持有期间同号重跑：不调外部
      const c = await provision(govC, tid, R, `m1-c-${i}`)
      expect(c.completed).toBe(false)
      expect(c.steps.find((s) => s.system === 'lago')?.status).toBe('RUNNING')
      expect(lagoCalls).toBe(2)

      dB.resolve()
      const b = await runB
      expect(b).toMatchObject({ ok: true, value: { completed: true } })
      expect(await stepOf(tid, 'PROVISION', 'lago', R)).toMatchObject({ status: 'SUCCEEDED', lease_owner: ownerB })
      const lagoMap = (await liveMappings(tid)).find((m) => m.system === 'lago')
      expect(lagoMap?.externalId).toBeTruthy()
      expect(lagoMap?.externalId).not.toBe(lateId)
      expect(lagoCalls).toBe(2)
      expect((await auditRows(tid, 'j5.tenant.provisioned')).length).toBe(1)
    })
  }

  it('M1 删除：A 的 lago purge 卡住、超租约后 B 接手；A 的 purge 随后返回，A 的写回不改 B 持有的 RUNNING 行、不抛原始错误；B 返回后 completed:true，外部全空，lago purge 共 2 次，删除审计 1 条', async () => {
    const tid = TEN(5)
    expect((await provision(gov, tid, req(10), 'm1d-p')).completed).toBe(true)
    const R = req(11)
    const ownerB = 'j5.tenant.delete:m1d-b'
    const lagoOrig = suite.billing.purgeTenantData.bind(suite.billing)
    const gateA = deferred<void>()
    const gateB = deferred<void>()
    let lagoCalls = 0
    vi.spyOn(suite.billing, 'purgeTenantData').mockImplementation(async (a: string) => {
      lagoCalls += 1
      if (lagoCalls === 1) await gateA.promise
      else if (lagoCalls === 2) await gateB.promise
      return lagoOrig(a)
    })

    const runA = settle(del(gov, tid, R, 'm1d-a'))
    await vi.waitFor(() => expect(lagoCalls).toBe(1))
    await ageRunning(tid, 'DELETE', 16)
    const runB = settle(del(govB, tid, R, 'm1d-b'))
    await vi.waitFor(() => expect(lagoCalls).toBe(2))
    expect(await stepOf(tid, 'DELETE', 'lago', R)).toMatchObject({ status: 'RUNNING', lease_owner: ownerB })

    gateA.resolve()
    const a = await runA
    expect(describeOutcome(a)).not.toMatch(/^raw:/)
    if (a.ok) expect(a.value.completed).toBe(false)
    // B 接手的全部步骤（lago 及其后尚未执行的系统）仍由 B 持有、仍 RUNNING
    for (const sys of ['lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami']) {
      expect({ sys, row: await stepOf(tid, 'DELETE', sys, R) }).toMatchObject({ sys, row: { status: 'RUNNING', lease_owner: ownerB } })
    }
    expect((await auditRows(tid, 'j5.tenant.deleted')).length).toBe(0)

    gateB.resolve()
    const b = await runB
    expect(b).toMatchObject({ ok: true, value: { completed: true } })
    expect(await stepOf(tid, 'DELETE', 'lago', R)).toMatchObject({ status: 'SUCCEEDED', lease_owner: ownerB })
    expect(lagoCalls).toBe(2)
    expect(await presence(tid)).toEqual(noData())
    expect(await liveMappings(tid)).toEqual([])
    expect((await auditRows(tid, 'j5.tenant.deleted')).length).toBe(1)
  })

  // ================================================================ M2 别租户的编号不当本租户孤儿

  it('M2 A、B 各自开户后，B 用新 requestId 重开户、lago 返回 A 的编号：B 的 lago 步骤 FAILED，B 的步骤字段与 B 商户可读的审计里都没有 A 的编号，A 映射不动', async () => {
    const tA = TEN(6)
    const tB = TEN(7)
    expect((await provision(gov, tA, req(20), 'm2-a')).completed).toBe(true)
    expect((await provision(gov, tB, req(21), 'm2-b')).completed).toBe(true)
    const aMaps = await liveMappings(tA)
    const aLago = aMaps.find((m) => m.system === 'lago')?.externalId as string
    const bLago = (await liveMappings(tB)).find((m) => m.system === 'lago')?.externalId
    expect(aLago).toBeTruthy()

    vi.spyOn(suite.billing, 'provisionTenant').mockImplementation(async () => ({ externalOrgId: aLago }))
    const r = await settle(provision(gov, tB, req(22), 'm2-b-again'))
    vi.restoreAllMocks()
    expect(describeOutcome(r)).toBe('resolved')
    if (r.ok) {
      expect(r.value.completed).toBe(false)
      expect(r.value.steps.find((s) => s.system === 'lago')?.status).toBe('FAILED')
      expect(JSON.stringify(r.value)).not.toContain(aLago)
    }
    const step = await stepOf(tB, 'PROVISION', 'lago', req(22))
    expect(step?.status).toBe('FAILED')
    expect(JSON.stringify(step?.result ?? null)).not.toContain(aLago)
    expect(step?.external_ref ?? '').not.toContain(aLago)
    expect(step?.last_error ?? '').not.toContain(aLago)

    // 以 B 商户成员身份读本租户审计：不得出现 A 的编号
    const bAudit = await t.db.asTenant({ tenantId: tB, userId: USER(7), actor: 'MEMBER' }, (tx) =>
      tx.query<{ action: string; metadata: unknown }>(`SELECT action, metadata FROM audit_log WHERE tenant_id = $1`, [tB]),
    )
    expect(bAudit.rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(bAudit.rows)).not.toContain(aLago)
    expect(bAudit.rows.filter((x) => x.action === 'j5.tenant.orphan_detected')).toEqual([])

    expect(await liveMappings(tA)).toEqual(aMaps)
    expect((await liveMappings(tB)).find((m) => m.system === 'lago')?.externalId).toBe(bLago)
  })

  // ================================================================ L1 恢复返回的编号不静默丢弃

  it('L1 停用过但无映射的 umami 与有映射的 lago 在恢复时返回新编号：各自 RESUME 步骤 result.orphanExternalIds 含新编号、孤儿审计各 1 条；映射不改不建；其余系统不记；重放不重复', async () => {
    const tid = TEN(8)
    const umamiOrig = suite.analytics.provisionTenant.bind(suite.analytics)
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (a: string, k: string) => {
      await umamiOrig(a, k)
      throw new Error('模拟 umami 响应超时')
    })
    expect((await provision(gov, tid, req(30), 'l1-p')).completed).toBe(false)
    vi.restoreAllMocks()
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
    const lagoBefore = (await liveMappings(tid)).find((m) => m.system === 'lago')?.externalId
    expect((await transition(tid, req(31), 'SUSPEND', 'l1-s')).completed).toBe(true)

    const umamiNew = `umami-resume-${randomBytes(4).toString('hex')}`
    const lagoNew = `lago-resume-${randomBytes(4).toString('hex')}`
    vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: umamiNew }))
    vi.spyOn(suite.billing, 'provisionTenant').mockImplementationOnce(async () => ({ externalOrgId: lagoNew }))
    const r = await transition(tid, req(32), 'RESUME', 'l1-r')
    vi.restoreAllMocks()
    expect(r.completed).toBe(true)

    for (const [sys, id] of [
      ['umami', umamiNew],
      ['lago', lagoNew],
    ] as const) {
      const s = await stepOf(tid, 'RESUME', sys, req(32))
      expect({ sys, status: s?.status }).toEqual({ sys, status: 'SUCCEEDED' })
      expect({ sys, orphans: resultOf(s?.result)?.orphanExternalIds ?? [] }).toEqual({ sys, orphans: [id] })
    }
    for (const sys of ALL_SYSTEMS.filter((k) => k !== 'umami' && k !== 'lago')) {
      const s = await stepOf(tid, 'RESUME', sys, req(32))
      expect({ sys, orphans: resultOf(s?.result)?.orphanExternalIds ?? [] }).toEqual({ sys, orphans: [] })
    }
    const audits = (await auditRows(tid, 'j5.tenant.orphan_detected')).filter((x) => x.metadata?.requestId === req(32))
    expect(audits.map((x) => [x.metadata?.system, x.metadata?.orphanExternalId]).sort()).toEqual([
      ['lago', lagoNew],
      ['umami', umamiNew],
    ])
    expect((await liveMappings(tid)).find((m) => m.system === 'lago')?.externalId).toBe(lagoBefore)
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)

    const spies = SYSTEM_ADAPTERS.map(([, pick]) => vi.spyOn(pick(suite), 'provisionTenant'))
    for (let k = 0; k < 2; k++) expect((await transition(tid, req(32), 'RESUME', `l1-r-replay-${k}`)).completed).toBe(true)
    expect(spies.reduce((n, s) => n + s.mock.calls.length, 0)).toBe(0)
    expect((await auditRows(tid, 'j5.tenant.orphan_detected')).filter((x) => x.metadata?.requestId === req(32))).toHaveLength(2)
  })

  // ================================================================ L2 开户、停用、恢复不外抛原始数据库错误

  const flipUmamiDuringChatwoot = (method: 'provisionTenant' | 'suspendTenant') => {
    const orig = (suite.inbox[method] as (...a: unknown[]) => Promise<unknown>).bind(suite.inbox)
    vi.spyOn(suite.inbox, method).mockImplementationOnce((async (...args: unknown[]) => {
      await setComp('umami', 'CANDIDATE')
      return orig(...args)
    }) as never)
  }
  const expectNoRaw = (o: Outcome<{ completed: boolean }>) => {
    expect(['resolved', 'AppError:invalid_state']).toContain(describeOutcome(o))
    if (o.ok) expect(o.value.completed).toBe(false)
  }

  it('L2 开户中途 umami 组件被改为 CANDIDATE（步骤 INSERT 触发器 P0001）：不外抛原始错误，AppError invalid_state 或 completed:false；umami 无映射', async () => {
    const tid = TEN(9)
    flipUmamiDuringChatwoot('provisionTenant')
    const r = await settle(provision(gov, tid, req(40), 'l2-p'))
    expectNoRaw(r)
    expect((await liveMappings(tid)).some((m) => m.system === 'umami')).toBe(false)
  })

  it('L2 停用中途 umami 组件被改为 CANDIDATE（P0001）：不外抛原始错误，AppError invalid_state 或 completed:false 且 umami 在 failedSystems', async () => {
    const tid = TEN(10)
    expect((await provision(gov, tid, req(41), 'l2-s-p')).completed).toBe(true)
    flipUmamiDuringChatwoot('suspendTenant')
    const r = await settle(transition(tid, req(42), 'SUSPEND', 'l2-s'))
    expectNoRaw(r)
    if (r.ok) expect(r.value.failedSystems).toContain('umami')
  })

  it('L2 恢复中途 umami 组件被改为 CANDIDATE（P0001）：不外抛原始错误，AppError invalid_state 或 completed:false', async () => {
    const tid = TEN(11)
    expect((await provision(gov, tid, req(43), 'l2-r-p')).completed).toBe(true)
    expect((await transition(tid, req(44), 'SUSPEND', 'l2-r-s')).completed).toBe(true)
    flipUmamiDuringChatwoot('provisionTenant')
    const r = await settle(transition(tid, req(45), 'RESUME', 'l2-r'))
    expectNoRaw(r)
  })
})
