// FIX-M-J5 独立验收测试（非实现方编写，J2-03）：编排请求 requestId 必须按 租户 + 动作 + requestId 核对。
// 对应交叉评审 docs/engineering/reviews/M-J5-cross-review.md 的两条“高”（跨租户串用、换动作复用）与“中”（停用后同号恢复）。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定：同一个 requestId 已被别的租户或别的动作用过时，provisionTenantSystems / transitionTenantSystems /
// deleteTenantSystems 必须抛 AppError，code 为 'idempotency_conflict'，且不得调用任何外部适配器、不得改映射、不得写成功审计。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const T_B = 'b6100000-0000-4000-8000-00000000000b'
const T_C = 'c6100000-0000-4000-8000-00000000000c'
const T_E = 'e6100000-0000-4000-8000-00000000000e'
const T_F = 'f6100000-0000-4000-8000-00000000000f'
const STAFF = 'e6100000-2222-4000-8000-000000000009'
const req = (n: number) => `a6100000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FIX-M-J5 独立验收核验' }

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

describe('FIX-M-J5 编排请求按租户与动作隔离（PGlite）', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: randomBytes(24).toString('hex') })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const dataPresence = async (tenantId: string) => {
    const out: Record<string, boolean> = {}
    for (const [key, pick] of SYSTEM_ADAPTERS) out[key] = await pick(suite).hasAnyTenantData(tenantId)
    return out
  }
  const mappingStatuses = async (tenantId: string) => {
    const maps = await gov.listTenantMappings(P, tenantId)
    return Object.fromEntries(maps.map((m) => [m.system, m.status]))
  }
  const auditCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const runCount = async (tenantId: string, action: string) => {
    const r = await t.db.asPlatform(P, (tx) =>
      tx.query<{ c: number }>(`SELECT count(*)::int AS c FROM provision_run WHERE tenant_id = $1 AND action = $2`, [tenantId, action]),
    )
    return r.rows[0]?.c ?? -1
  }
  const spyAllExternal = () =>
    SYSTEM_ADAPTERS.flatMap(([, pick]) => {
      const a = pick(suite)
      return [vi.spyOn(a, 'provisionTenant'), vi.spyOn(a, 'suspendTenant'), vi.spyOn(a, 'purgeTenantData')]
    })
  const allTrue = Object.fromEntries(ALL_SYSTEMS.map((k) => [k, true]))
  const allFalse = Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${T_B}','fix-j5-b','FIX J5 B Ltd','乙','MY','lighting','1.0'),
        ('${T_C}','fix-j5-c','FIX J5 C Ltd','丙','MY','lighting','1.0'),
        ('${T_E}','fix-j5-e','FIX J5 E Ltd','戊','MY','lighting','1.0'),
        ('${T_F}','fix-j5-f','FIX J5 F Ltd','己','MY','lighting','1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fix-j5-staff@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })

  afterAll(async () => {
    await t.close()
  })

  it('高-跨租户·开户：丙用乙开户的 requestId 开户必须抛 idempotency_conflict，丙在 9 个系统里没有任何对象；丙用自己的新 requestId 才开户成功', async () => {
    const pB = await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pb' }, { tenantId: T_B, requestId: req(1) })
    expect(pB.completed).toBe(true)

    const spies = spyAllExternal()
    try {
      for (let i = 0; i < 2; i++) {
        await expect(gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: `pc-bad-${i}` }, { tenantId: T_C, requestId: req(1) })).rejects.toMatchObject({
          code: 'idempotency_conflict',
        })
      }
      for (const s of spies) expect(s).not.toHaveBeenCalled()
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(await gov.listTenantMappings(P, T_C)).toHaveLength(0)
    expect(await dataPresence(T_C)).toEqual(allFalse)
    expect(await runCount(T_C, 'PROVISION')).toBe(0)
    expect(await auditCount(T_C, 'j5.tenant.provisioned')).toBe(0)

    const pC = await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pc' }, { tenantId: T_C, requestId: req(2) })
    expect(pC.completed).toBe(true)
    expect(await mappingStatuses(T_C)).toEqual(allStatus('ACTIVE'))
    expect(await dataPresence(T_C)).toEqual(allTrue)
    const extB = new Set(pB.steps.map((s) => s.externalId))
    for (const s of pC.steps) expect(extB.has(s.externalId)).toBe(false)
  })

  it('高-跨租户·停用与恢复：丙用乙的停用/恢复 requestId 发起必须抛 idempotency_conflict 且丙映射不变；用自己的新 requestId 才生效', async () => {
    const sB = await gov.transitionTenantSystems(
      { workflowKey: 'fix.t', runId: 'sb' },
      { tenantId: T_B, requestId: req(3), action: 'SUSPEND', reason: '乙风控冻结' },
    )
    expect(sB.completed).toBe(true)
    const rB = await gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'rb' }, { tenantId: T_B, requestId: req(4), action: 'RESUME' })
    expect(rB.completed).toBe(true)

    await expect(
      gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'sc-bad' }, { tenantId: T_C, requestId: req(3), action: 'SUSPEND', reason: '丙冻结' }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(await mappingStatuses(T_C)).toEqual(allStatus('ACTIVE'))
    expect(await runCount(T_C, 'SUSPEND')).toBe(0)
    expect(await auditCount(T_C, 'j5.tenant.suspended')).toBe(0)

    const sC = await gov.transitionTenantSystems(
      { workflowKey: 'fix.t', runId: 'sc' },
      { tenantId: T_C, requestId: req(5), action: 'SUSPEND', reason: '丙冻结' },
    )
    expect(sC.completed).toBe(true)
    expect(await mappingStatuses(T_C)).toEqual(allStatus('SUSPENDED'))

    await expect(
      gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'rc-bad' }, { tenantId: T_C, requestId: req(4), action: 'RESUME' }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(await mappingStatuses(T_C)).toEqual(allStatus('SUSPENDED'))
    expect(await runCount(T_C, 'RESUME')).toBe(0)
    expect(await auditCount(T_C, 'j5.tenant.resumed')).toBe(0)

    const rC = await gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'rc' }, { tenantId: T_C, requestId: req(6), action: 'RESUME' })
    expect(rC.completed).toBe(true)
    expect(await mappingStatuses(T_C)).toEqual(allStatus('ACTIVE'))
    expect(await mappingStatuses(T_B)).toEqual(allStatus('ACTIVE'))
  })

  it('高-跨租户·删除：丙用乙删除请求的 requestId 删除必须抛 idempotency_conflict，丙数据与映射原样且不记删除审计；丙用新 requestId 删除才真正清空并拿到自己的凭证', async () => {
    const dB = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'db' }, { tenantId: T_B, requestId: req(7), reason: '乙注销' })
    expect(dB.completed).toBe(true)
    expect(dB.deletedSystems).toHaveLength(9)

    const spies = spyAllExternal()
    try {
      for (let i = 0; i < 2; i++) {
        await expect(
          gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: `dc-bad-${i}` }, { tenantId: T_C, requestId: req(7), reason: '丙注销' }),
        ).rejects.toMatchObject({ code: 'idempotency_conflict' })
      }
      for (const s of spies) expect(s).not.toHaveBeenCalled()
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(await dataPresence(T_C)).toEqual(allTrue)
    expect(await mappingStatuses(T_C)).toEqual(allStatus('ACTIVE'))
    expect(await runCount(T_C, 'DELETE')).toBe(0)
    expect(await auditCount(T_C, 'j5.tenant.deleted')).toBe(0)

    const dC = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'dc' }, { tenantId: T_C, requestId: req(8), reason: '丙注销' })
    expect(dC.completed).toBe(true)
    expect(dC.failedSystems).toEqual([])
    expect([...dC.deletedSystems.map((d) => d.system)].sort()).toEqual(ALL_SYSTEMS)
    const runsB = new Set(dB.deletedSystems.map((d) => d.runId))
    const proofsB = new Set(dB.deletedSystems.map((d) => d.proofId))
    for (const d of dC.deletedSystems) {
      expect(runsB.has(d.runId)).toBe(false)
      expect(proofsB.has(d.proofId)).toBe(false)
    }
    const runRows = await t.db.asPlatform(P, (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM provision_run WHERE tenant_id = $1 AND action = 'DELETE' AND status = 'SUCCEEDED'`, [T_C]),
    )
    expect(new Set(runRows.rows.map((r) => r.id))).toEqual(new Set(dC.deletedSystems.map((d) => d.runId)))
    expect(await dataPresence(T_C)).toEqual(allFalse)
    expect(await mappingStatuses(T_C)).toEqual(allStatus('DELETED'))
    expect(await auditCount(T_C, 'j5.tenant.deleted')).toBe(1)
  })

  it('高-换动作：删除复用开户的 requestId 必须抛 idempotency_conflict（重放两次都拒），外部数据、映射不变，不写 j5.tenant.deleted；停用复用开户 requestId 同样被拒', async () => {
    const p = await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pe' }, { tenantId: T_E, requestId: req(9) })
    expect(p.completed).toBe(true)

    const spies = spyAllExternal()
    try {
      for (let i = 0; i < 2; i++) {
        await expect(
          gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: `de-bad-${i}` }, { tenantId: T_E, requestId: req(9), reason: '戊注销' }),
        ).rejects.toMatchObject({ code: 'idempotency_conflict' })
      }
      await expect(
        gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'se-bad' }, { tenantId: T_E, requestId: req(9), action: 'SUSPEND', reason: '戊冻结' }),
      ).rejects.toMatchObject({ code: 'idempotency_conflict' })
      for (const s of spies) expect(s).not.toHaveBeenCalled()
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(await dataPresence(T_E)).toEqual(allTrue)
    expect(await mappingStatuses(T_E)).toEqual(allStatus('ACTIVE'))
    expect(await runCount(T_E, 'DELETE')).toBe(0)
    expect(await runCount(T_E, 'SUSPEND')).toBe(0)
    expect(await auditCount(T_E, 'j5.tenant.deleted')).toBe(0)
    expect(await auditCount(T_E, 'j5.tenant.suspended')).toBe(0)
  })

  it('中-停用后同号恢复：用停用的 requestId 发恢复必须抛 idempotency_conflict 且映射仍是 SUSPENDED；换新 requestId 恢复后变 ACTIVE，重放该恢复只生效一次', async () => {
    expect((await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pf' }, { tenantId: T_F, requestId: req(10) })).completed).toBe(true)
    const s = await gov.transitionTenantSystems(
      { workflowKey: 'fix.t', runId: 'sf' },
      { tenantId: T_F, requestId: req(11), action: 'SUSPEND', reason: '己风控冻结' },
    )
    expect(s.completed).toBe(true)
    expect(await mappingStatuses(T_F)).toEqual(allStatus('SUSPENDED'))

    await expect(
      gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: 'rf-bad' }, { tenantId: T_F, requestId: req(11), action: 'RESUME' }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(await mappingStatuses(T_F)).toEqual(allStatus('SUSPENDED'))
    expect(await runCount(T_F, 'RESUME')).toBe(0)
    expect(await auditCount(T_F, 'j5.tenant.resumed')).toBe(0)

    for (let i = 0; i < 3; i++) {
      const r = await gov.transitionTenantSystems({ workflowKey: 'fix.t', runId: `rf-${i}` }, { tenantId: T_F, requestId: req(12), action: 'RESUME' })
      expect(r.completed).toBe(true)
      expect(await mappingStatuses(T_F)).toEqual(allStatus('ACTIVE'))
    }
    expect(await runCount(T_F, 'RESUME')).toBe(9)
    expect(await auditCount(T_F, 'j5.tenant.resumed')).toBe(1)
  })
})
