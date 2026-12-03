// FIX-M-J5-C 第二轮预审回归测试（非实现方编写，J2-03）：失去租约的开户写回不得把本租户正在用的编号登记成孤儿。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现，不是真实系统集成。
//
// 约定：持有者 A 的 lago 外部调用卡住 → 超过 15 分钟租约 → 持有者 B 同号重跑接手并完成（写了映射 X）。
//   a) A 随后返回同一个编号 X（外部按幂等键返回同一对象，正常情况）：X 等于本租户该系统的有效（非 DELETED）映射，
//      不记孤儿——不写 j5.tenant.orphan_detected、任何步骤的 result.orphanExternalIds 都不含 X；
//      A 不抛原始驱动错误，A 的结果 completed:false（它失去了租约）；B 的 SUCCEEDED 行与映射不变。
//   b) A 返回不同编号 Y：仍按 fix-m-j5-c-review M1 的约定记孤儿审计 1 条（orphanExternalId = Y），映射仍是 X。
// 恢复路径“返回编号等于有效映射时不记孤儿”已由 fix-m-j5-c-review.test.ts 的 L1（其余 7 个系统 orphans 为空）锁定。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const TEN = (n: number) => `c8${String(n).padStart(6, '0')}-0000-4000-8000-0000000000c8`
const STAFF = 'e8f00000-2222-4000-8000-000000000009'
const req = (n: number) => `a8f00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5-C 第二轮预审回归核验' }

const deferred = <T>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('FIX-M-J5-C 第二轮预审：失去租约的开户写回不把本租户有效映射编号记成孤儿（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  let govB: ReturnType<typeof createPgOssGovernanceService>

  const provision = (g: typeof gov, tenantId: string, requestId: string, runId: string) =>
    g.provisionTenantSystems({ workflowKey: 'j5.tenant.provision', runId }, { tenantId, requestId })
  const lagoMap = async (tenantId: string) =>
    (await gov.listTenantMappings(P, tenantId)).filter((m) => m.system === 'lago' && m.status !== 'DELETED').map((m) => m.externalId)
  const orphanAudits = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM audit_log WHERE tenant_id = $1 AND action = 'j5.tenant.orphan_detected'`, [
          tenantId,
        ]),
      )
    ).rows
  const lagoSteps = async (tenantId: string) =>
    (
      await t.db.asPlatform(P, (tx) =>
        tx.query<{ status: string; lease_owner: string | null; external_ref: string | null; result: unknown }>(
          `SELECT status, lease_owner, external_ref, result FROM provision_run WHERE tenant_id = $1 AND action = 'PROVISION' AND system = 'lago'`,
          [tenantId],
        ),
      )
    ).rows
  const ageRunning = async (tenantId: string, minutesAgo: number) => {
    await t.admin.exec(`ALTER TABLE provision_run DISABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run DISABLE TRIGGER provision_run_touch_updated_at;
      SET ROLE app_platform;
      UPDATE provision_run
         SET started_at = now() - interval '${minutesAgo} minutes', updated_at = now() - interval '${minutesAgo} minutes'
       WHERE tenant_id = '${tenantId}' AND action = 'PROVISION' AND status = 'RUNNING';
      RESET ROLE;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_guard;
      ALTER TABLE provision_run ENABLE TRIGGER provision_run_touch_updated_at;`)
  }

  // A 卡在 lago；超租约后 B 接手并完成；随后让 A 的调用返回 aReturns(X)。返回 A 的结果与 X
  const lostLeaseScenario = async (tenantId: string, requestId: string, tag: string, aReturns: (x: string) => string) => {
    const lagoOrig = suite.billing.provisionTenant.bind(suite.billing)
    const dA = deferred<void>()
    let calls = 0
    vi.spyOn(suite.billing, 'provisionTenant').mockImplementation(async (a: string, k: string) => {
      calls += 1
      if (calls === 1) {
        await dA.promise
        const r = await lagoOrig(a, k)
        return { externalOrgId: aReturns(r.externalOrgId) }
      }
      return lagoOrig(a, k)
    })
    const runA = provision(gov, tenantId, requestId, `${tag}-a`).then(
      (v) => ({ ok: true as const, completed: v.completed }),
      (e: unknown) => ({ ok: false as const, appError: e instanceof AppError, code: (e as { code?: unknown })?.code }),
    )
    await vi.waitFor(() => expect(calls).toBe(1))
    await ageRunning(tenantId, 16)
    const b = await provision(govB, tenantId, requestId, `${tag}-b`)
    expect(b.completed).toBe(true)
    const x = (await lagoMap(tenantId))[0] as string
    expect(x).toBeTruthy()
    dA.resolve()
    const a = await runA
    expect(calls).toBe(2)
    return { a, x }
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    const vals = Array.from(
      { length: 4 },
      (_, i) => `('${TEN(i + 1)}','fixj5crev2-${i + 1}','FixJ5C Rev2 ${i + 1} Ltd','测试商户','MY','lighting','1.0')`,
    ).join(',')
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ${vals};
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fixj5crev2-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    govB = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => {
    await t.close()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a) A 失去租约后返回与本租户有效映射相同的编号 X：不写孤儿审计、任何 orphanExternalIds 都不含 X；A 不抛原始错误且 completed:false；B 的行与映射不变', async () => {
    const tid = TEN(1)
    const { a, x } = await lostLeaseScenario(tid, req(1), 'r2a', (id) => id)
    expect(a.ok || a.appError).toBe(true)
    if (a.ok) expect(a.completed).toBe(false)
    expect(await orphanAudits(tid)).toEqual([])
    const steps = await lagoSteps(tid)
    expect(steps.map((s) => [s.status, s.lease_owner, s.external_ref])).toEqual([['SUCCEEDED', 'j5.tenant.provision:r2a-b', x]])
    for (const s of steps) expect(JSON.stringify(s.result ?? null)).not.toContain(x)
    expect(await lagoMap(tid)).toEqual([x])
  })

  it('b) 回归：A 失去租约后返回不同编号 Y：孤儿审计恰 1 条（orphanExternalId = Y），映射仍是 X，A 不抛原始错误', async () => {
    const tid = TEN(2)
    const y = `lago-late-${randomBytes(4).toString('hex')}`
    const { a, x } = await lostLeaseScenario(tid, req(2), 'r2b', () => y)
    expect(a.ok || a.appError).toBe(true)
    if (a.ok) expect(a.completed).toBe(false)
    const audits = await orphanAudits(tid)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.metadata).toMatchObject({ requestId: req(2), system: 'lago', orphanExternalId: y })
    expect(await lagoMap(tid)).toEqual([x])
  })
})
