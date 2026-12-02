// FIX-M-J5 反例验收测试（J2-03 独立测试作者编写，实现者不得修改）
// 依据：docs/engineering/reviews/M-J5-cross-review.md 的高级、中级发现（另顺带覆盖低级发现“删除后再开户事务中止”）。
//
// 实现者需遵守的接口约定：
// 1. requestId 归属：同一个 requestId 只属于一个租户、一个动作。provision/transition/reconcile/delete/export
//    用到已被别的租户或别的动作占用的 requestId 时，必须在调用任何适配器副作用之前抛出
//    AppError，code 为 'conflict' 或 'invalid_input'；不得把别的租户的执行记录当作本次成功返回。
// 2. reconcileTenantSystems(sysCtx, { tenantId, requestId })：
//    - 每个系统独立执行（保存点或独立事务），某个适配器抛错时其余系统的 RECONCILE 执行记录照常落库为 SUCCEEDED，
//      出错系统落 FAILED（last_error 非空）；整体调用可以返回结果数组，也可以在记录落库后抛错。
//    - 同一 requestId 重试不报唯一约束错误：已成功的系统直接返回原 runId，失败的系统重试同一行，
//      最终该 requestId 下每个系统恰好一行 provision_run。
//    - 结果比较外部编号：适配器当前给出的外部编号（通过 provisionTenant 以原幂等键回读，或适配器若提供
//      lookupExternalId(tenantId) 则用它）与 ext_tenant_map.external_id 不一致时，结论为 'MISMATCH'。
// 3. deleteTenantSystems：不论有无映射，都要对 9 个 R1 系统逐个调用 hasAnyTenantData 复核；
//    有任何系统删除后仍残留数据，completed 不得为 true，且该系统列入 failedSystems、映射不得置 DELETED。
//    同一 requestId 重放只生效一次（不重复调用 purgeTenantData，runId 不变）。
// 4. 删除后对同一租户重新开户不得因 ext_tenant_map_external_uq 冲突抛出 “current transaction is aborted”。
// 5. J5-09 导出：新增 exportTenantSystems(sysCtx, { tenantId, requestId, reason?, requestedBy? })，返回
//    { completed: boolean; exportedSystems: readonly { system: string; runId: string; artifactRef: string }[];
//      failedSystems: readonly string[] }；每个系统一行 provision_run（action='EXPORT'，status='SUCCEEDED'，
//    external_ref = artifactRef），成功后写 audit_log（action='j5.tenant.exported'，tenant_id = 该租户）；
//    导出不改变映射状态、不删除外部数据；同一 requestId 重放返回相同 runId 且不新增执行记录。
//    本轮只验收 EXPORT，不验收 PURGE。
// 6. seedComponentRegistry：9 个 R1 系统的 version / image_digest / 发布与锁定时间从
//    infra/selfhosted/selfhosted-stack.json 派生：version = upstreamVersion，image_digest = 摘要部分，
//    pinned_at − version_released_at（按天取整）= releaseAgeDays；不得 9 个系统同一写死的发布时间。

import { createAdapterSuite } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService, loadDefaultSelfHostedSpecs } from '../src/index.ts'

const TENANT_A = 'a5f00000-0000-4000-8000-00000000000a'
const TENANT_B = 'b5f00000-0000-4000-8000-00000000000b'
const TENANT_C = 'c5f00000-0000-4000-8000-00000000000c' // 无映射、外部无数据
const TENANT_D = 'd5f00000-0000-4000-8000-00000000000d' // 无映射、外部有残留
const TENANT_E = 'e5f00000-0000-4000-8000-00000000000e' // 删除不彻底 → 重试 → 再开户
const TENANT_F = 'f5f00000-0000-4000-8000-00000000000f' // 尝试借用他人 requestId 开户
const STAFF_ID = 'e5f00000-2222-4000-8000-000000000009'

const REQ = (n: number): string => `9f500000-3333-4000-8000-${String(n).padStart(12, '0')}`
const REQ_PROV_A = REQ(1)
const REQ_PROV_B = REQ(2)
const REQ_PROV_E = REQ(3)

const STAFF = { staffId: STAFF_ID, reason: 'FIX-M-J5 反例验收核验' }

const SYSTEMS = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami'] as const
type SystemKey = (typeof SYSTEMS)[number]

/** 治理系统键 → 适配器套件属性（与 db-governance.ts 的 selectAdapter 对应） */
const SUITE_KEY: Record<SystemKey, string> = {
  logto: 'auth',
  litellm: 'modelGateway',
  lago: 'billing',
  novu: 'notification',
  chatwoot: 'inbox',
  'trigger-dev': 'workflow',
  umami: 'analytics',
  langfuse: 'observability',
  hyperswitch: 'payment',
}
/** selfhosted-stack.json 里的 key */
const SPEC_KEY: Record<SystemKey, string> = {
  logto: 'logto',
  litellm: 'litellm',
  lago: 'lago',
  novu: 'novu',
  chatwoot: 'chatwoot',
  'trigger-dev': 'trigger_dev',
  umami: 'umami',
  langfuse: 'langfuse',
  hyperswitch: 'hyperswitch',
}

interface Lifecycle {
  provisionTenant(tenantId: string, idempotencyKey: string): Promise<{ externalOrgId: string }>
  suspendTenant(tenantId: string): Promise<void>
  purgeTenantData(tenantId: string): Promise<{ deletedCount: number; proofId: string }>
  hasAnyTenantData(tenantId: string): Promise<boolean>
  lookupExternalId?: (tenantId: string) => Promise<string | null>
}

type AnyFn = (...args: never[]) => unknown

async function expectOwnershipRejected(p: Promise<unknown>): Promise<void> {
  let caught: unknown = null
  try {
    await p
  } catch (err) {
    caught = err
  }
  expect(caught, '复用别的租户或别的动作的 requestId 必须报错').toBeInstanceOf(AppError)
  expect(['conflict', 'invalid_input']).toContain((caught as AppError).code)
}

describe('FIX-M-J5 交叉评审发现反例验收', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: 'test-secret-for-local' })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  const adapterOf = (sys: SystemKey): Lifecycle => (suite as unknown as Record<string, Lifecycle>)[SUITE_KEY[sys]] as Lifecycle

  async function dataPresence(tenantId: string): Promise<Record<SystemKey, boolean>> {
    const out = {} as Record<SystemKey, boolean>
    for (const s of SYSTEMS) out[s] = await adapterOf(s).hasAnyTenantData(tenantId)
    return out
  }

  async function runRows(where: string, params: unknown[]) {
    return t.db.asPlatform(STAFF, async (tx) => {
      const r = await tx.query<{
        id: string
        tenant_id: string
        system: string
        action: string
        status: string
        external_ref: string | null
        last_error: string | null
        request_id: string
      }>(`SELECT id, tenant_id, system, action, status, external_ref, last_error, request_id FROM provision_run WHERE ${where} ORDER BY system`, params)
      return r.rows
    })
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${TENANT_A}', 'fixj5-a', 'FIX J5 Tenant A Ltd', '修复验收租户甲', 'MY', 'lighting', '1.0'),
        ('${TENANT_B}', 'fixj5-b', 'FIX J5 Tenant B Ltd', '修复验收租户乙', 'SG', 'lighting', '1.0'),
        ('${TENANT_C}', 'fixj5-c', 'FIX J5 Tenant C Ltd', '修复验收租户丙', 'SG', 'lighting', '1.0'),
        ('${TENANT_D}', 'fixj5-d', 'FIX J5 Tenant D Ltd', '修复验收租户丁', 'SG', 'lighting', '1.0'),
        ('${TENANT_E}', 'fixj5-e', 'FIX J5 Tenant E Ltd', '修复验收租户戊', 'SG', 'lighting', '1.0'),
        ('${TENANT_F}', 'fixj5-f', 'FIX J5 Tenant F Ltd', '修复验收租户己', 'SG', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF_ID}', 'fixj5-ops@platform.example', '平台治理运维员工', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'OPERATIONS');
      RESET ROLE;
    `)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry({ staffId: STAFF_ID, reason: '初始化开源组件台账' })
    for (const [tenantId, requestId] of [
      [TENANT_A, REQ_PROV_A],
      [TENANT_B, REQ_PROV_B],
      [TENANT_E, REQ_PROV_E],
    ] as const) {
      const r = await gov.provisionTenantSystems({ workflowKey: 'j5.provision', runId: `prov-${tenantId}` }, { tenantId, requestId })
      if (!r.completed) throw new Error(`前置开户失败：${tenantId}`)
    }
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await t.close()
  })

  // ------------------------------------------------------------------ 发现 1（高）
  it('高-1：用租户甲开户的 requestId 删除租户乙被拒，乙的映射与外部数据仍在，甲不受影响', async () => {
    const purgeSpies = SYSTEMS.map((s) => vi.spyOn(adapterOf(s) as unknown as Record<string, AnyFn>, 'purgeTenantData'))
    try {
      await expectOwnershipRejected(
        gov.deleteTenantSystems(
          { workflowKey: 'j5.delete', runId: 'del-b-hijack' },
          { tenantId: TENANT_B, requestId: REQ_PROV_A, reason: '借用他人请求号删除' },
        ),
      )
      for (const spy of purgeSpies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of purgeSpies) spy.mockRestore()
    }

    const mapB = await gov.listTenantMappings(STAFF, TENANT_B)
    expect(mapB).toHaveLength(9)
    expect(mapB.every((m) => m.status === 'ACTIVE')).toBe(true)
    const mapA = await gov.listTenantMappings(STAFF, TENANT_A)
    expect(mapA).toHaveLength(9)
    expect(mapA.every((m) => m.status === 'ACTIVE')).toBe(true)
    expect(Object.values(await dataPresence(TENANT_B)).every(Boolean)).toBe(true)
    expect(Object.values(await dataPresence(TENANT_A)).every(Boolean)).toBe(true)

    // 甲的开户请求号下依旧只有甲的 9 条 PROVISION 记录
    const rows = await runRows('request_id = $1', [REQ_PROV_A])
    expect(rows).toHaveLength(9)
    expect(rows.every((r) => r.tenant_id === TENANT_A && r.action === 'PROVISION')).toBe(true)
    expect(await runRows(`tenant_id = $1 AND action = 'DELETE'`, [TENANT_B])).toHaveLength(0)
  })

  it('高-2：停用请求复用开户 requestId 被拒，映射保持 ACTIVE 且不调用 suspendTenant', async () => {
    const suspendSpies = SYSTEMS.map((s) => vi.spyOn(adapterOf(s) as unknown as Record<string, AnyFn>, 'suspendTenant'))
    try {
      await expectOwnershipRejected(
        gov.transitionTenantSystems(
          { workflowKey: 'j5.transition', runId: 'susp-a-reuse' },
          { tenantId: TENANT_A, requestId: REQ_PROV_A, action: 'SUSPEND', reason: '复用开户请求号停用' },
        ),
      )
      for (const spy of suspendSpies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of suspendSpies) spy.mockRestore()
    }
    const mapA = await gov.listTenantMappings(STAFF, TENANT_A)
    expect(mapA.every((m) => m.status === 'ACTIVE')).toBe(true)
    expect(await runRows(`tenant_id = $1 AND action = 'SUSPEND'`, [TENANT_A])).toHaveLength(0)
  })

  it('高-3：同一 requestId 只属于一个租户和一个动作——借用甲的开户号给己开户、给乙对账均被拒；甲原样重放只生效一次', async () => {
    await expectOwnershipRejected(
      gov.provisionTenantSystems({ workflowKey: 'j5.provision', runId: 'prov-f-hijack' }, { tenantId: TENANT_F, requestId: REQ_PROV_A }),
    )
    expect(await gov.listTenantMappings(STAFF, TENANT_F)).toHaveLength(0)
    expect(await runRows('tenant_id = $1', [TENANT_F])).toHaveLength(0)

    await expectOwnershipRejected(
      gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'recn-b-hijack' }, { tenantId: TENANT_B, requestId: REQ_PROV_A }),
    )
    expect(await runRows(`tenant_id = $1 AND action = 'RECONCILE'`, [TENANT_B])).toHaveLength(0)

    // 合法重放：甲用自己的开户号重放两次，不调用适配器、不新增记录
    const provSpies = SYSTEMS.map((s) => vi.spyOn(adapterOf(s) as unknown as Record<string, AnyFn>, 'provisionTenant'))
    try {
      for (let i = 0; i < 2; i += 1) {
        const r = await gov.provisionTenantSystems({ workflowKey: 'j5.provision', runId: `prov-a-replay-${i}` }, { tenantId: TENANT_A, requestId: REQ_PROV_A })
        expect(r.completed).toBe(true)
      }
      for (const spy of provSpies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of provSpies) spy.mockRestore()
    }
    expect(await runRows('request_id = $1', [REQ_PROV_A])).toHaveLength(9)
  })

  // ------------------------------------------------------------------ 发现 2（中）：对账
  it('中-对账：某系统适配器抛错时其余 8 个系统结果照常落库；同一 requestId 重试不撞唯一约束并补齐；再次重放只生效一次', async () => {
    const reqId = REQ(20)
    const bSnapshot = await gov.listTenantMappings(STAFF, TENANT_B)
    const failSpy = vi
      .spyOn(adapterOf('lago') as unknown as Record<string, AnyFn>, 'hasAnyTenantData')
      .mockRejectedValueOnce(new Error('模拟 Lago 连接超时') as never)
    try {
      try {
        await gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'recn-a-1' }, { tenantId: TENANT_A, requestId: reqId })
      } catch {
        // 允许整体抛错，但其余系统的记录必须已落库
      }
    } finally {
      failSpy.mockRestore()
    }
    const first = await runRows('request_id = $1', [reqId])
    expect(first.filter((r) => r.status === 'SUCCEEDED')).toHaveLength(8)
    const failed = first.filter((r) => r.status === 'FAILED')
    expect(failed.map((r) => r.system)).toEqual(['lago'])
    expect(failed[0]?.last_error ?? '').toContain('模拟 Lago 连接超时')
    const succeededIds = new Map(first.filter((r) => r.status === 'SUCCEEDED').map((r) => [r.system, r.id]))

    const retry = await gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'recn-a-2' }, { tenantId: TENANT_A, requestId: reqId })
    expect([...retry.map((r) => r.system)].sort()).toEqual([...SYSTEMS])
    expect(retry.every((r) => r.reconcileResult === 'MATCH')).toBe(true)
    for (const r of retry) {
      if (succeededIds.has(r.system)) expect(r.runId).toBe(succeededIds.get(r.system))
    }
    const afterRetry = await runRows('request_id = $1', [reqId])
    expect(afterRetry).toHaveLength(9)
    expect(afterRetry.every((r) => r.status === 'SUCCEEDED' && r.tenant_id === TENANT_A && r.action === 'RECONCILE')).toBe(true)

    const replay = await gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'recn-a-3' }, { tenantId: TENANT_A, requestId: reqId })
    expect(new Map(replay.map((r) => [r.system, r.runId]))).toEqual(new Map(retry.map((r) => [r.system, r.runId])))
    expect(await runRows('request_id = $1', [reqId])).toHaveLength(9)

    // 跨租户：对账甲不触碰乙的映射
    const bAfter = await gov.listTenantMappings(STAFF, TENANT_B)
    expect(bAfter.map((m) => [m.system, m.reconcileResult, m.lastRunId])).toEqual(bSnapshot.map((m) => [m.system, m.reconcileResult, m.lastRunId]))
  })

  it('中-对账：外部系统当前编号与映射不一致时结论为 MISMATCH，并写回 ext_tenant_map', async () => {
    const target = adapterOf('novu') as unknown as Record<string, AnyFn>
    const drifted = `novu-org-drifted-${TENANT_B}`
    const spies = [vi.spyOn(target, 'provisionTenant').mockResolvedValue({ externalOrgId: drifted } as never)]
    if (typeof target.lookupExternalId === 'function') spies.push(vi.spyOn(target, 'lookupExternalId').mockResolvedValue(drifted as never))
    let res: Awaited<ReturnType<typeof gov.reconcileTenantSystems>>
    try {
      res = await gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'recn-b-drift' }, { tenantId: TENANT_B, requestId: REQ(21) })
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(res).toHaveLength(9)
    const bySys = new Map(res.map((r) => [r.system, r.reconcileResult]))
    expect(bySys.get('novu')).toBe('MISMATCH')
    expect(res.filter((r) => r.system !== 'novu').every((r) => r.reconcileResult === 'MATCH')).toBe(true)
    const mapB = await gov.listTenantMappings(STAFF, TENANT_B)
    expect(mapB.find((m) => m.system === 'novu')?.reconcileResult).toBe('MISMATCH')
    expect(mapB.find((m) => m.system === 'novu')?.status).toBe('ACTIVE')
  })

  // ------------------------------------------------------------------ 发现 3（中）：删除复核
  it('中-删除：无映射且外部无数据的租户删除时逐系统调用 hasAnyTenantData 复核后才算完成', async () => {
    const spies = SYSTEMS.map((s) => vi.spyOn(adapterOf(s) as unknown as Record<string, AnyFn>, 'hasAnyTenantData'))
    let res: Awaited<ReturnType<typeof gov.deleteTenantSystems>>
    try {
      res = await gov.deleteTenantSystems({ workflowKey: 'j5.delete', runId: 'del-c' }, { tenantId: TENANT_C, requestId: REQ(30), reason: '注销无映射租户' })
      SYSTEMS.forEach((s, i) => {
        expect(
          spies[i]?.mock.calls.some((c) => (c as unknown[])[0] === TENANT_C),
          `${s} 未复核`,
        ).toBe(true)
      })
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(res.completed).toBe(true)
    expect(res.failedSystems).toEqual([])
  })

  it('中-删除：无映射但外部有残留（开户半途建好）时，不能在仍有残留的情况下返回 completed=true', async () => {
    await adapterOf('umami').provisionTenant(TENANT_D, 'manual-partial-provision')
    await adapterOf('logto').provisionTenant(TENANT_D, 'manual-partial-provision')
    expect(await adapterOf('umami').hasAnyTenantData(TENANT_D)).toBe(true)

    const res = await gov.deleteTenantSystems(
      { workflowKey: 'j5.delete', runId: 'del-d' },
      { tenantId: TENANT_D, requestId: REQ(31), reason: '注销部分开户租户' },
    )
    const presence = await dataPresence(TENANT_D)
    const residual = SYSTEMS.filter((s) => presence[s])
    if (residual.length > 0) {
      expect(res.completed).toBe(false)
      for (const s of residual) expect(res.failedSystems).toContain(s)
    } else {
      // 实现选择顺带清掉残留：则必须留有这两个系统的删除凭证
      expect(res.completed).toBe(true)
      expect(res.deletedSystems.map((d) => d.system)).toEqual(expect.arrayContaining(['logto', 'umami']))
    }
    // 两种实现都不允许“有残留却宣布完成”
    expect(res.completed && residual.length > 0).toBe(false)
  })

  it('中-删除：purge 报成功但复核仍有数据时不算完成，映射不置 DELETED；同一 requestId 重试补齐，再重放只生效一次', async () => {
    const reqId = REQ(32)
    const target = adapterOf('langfuse') as unknown as Record<string, AnyFn>
    const fakePurge = vi.spyOn(target, 'purgeTenantData').mockResolvedValueOnce({ deletedCount: 0, proofId: 'proof-langfuse-fake' } as never)
    let first: Awaited<ReturnType<typeof gov.deleteTenantSystems>>
    try {
      first = await gov.deleteTenantSystems({ workflowKey: 'j5.delete', runId: 'del-e-1' }, { tenantId: TENANT_E, requestId: reqId, reason: '注销租户戊' })
    } finally {
      fakePurge.mockRestore()
    }
    expect(await adapterOf('langfuse').hasAnyTenantData(TENANT_E)).toBe(true)
    expect(first.completed).toBe(false)
    expect(first.failedSystems).toContain('langfuse')
    expect(first.deletedSystems.map((d) => d.system)).not.toContain('langfuse')
    const mapAfterFirst = await gov.listTenantMappings(STAFF, TENANT_E)
    expect(mapAfterFirst.find((m) => m.system === 'langfuse')?.status).not.toBe('DELETED')

    const retry = await gov.deleteTenantSystems({ workflowKey: 'j5.delete', runId: 'del-e-2' }, { tenantId: TENANT_E, requestId: reqId, reason: '注销租户戊' })
    expect(retry.completed).toBe(true)
    expect([...retry.deletedSystems.map((d) => d.system)].sort()).toEqual([...SYSTEMS])
    expect(Object.values(await dataPresence(TENANT_E)).some(Boolean)).toBe(false)
    expect((await gov.listTenantMappings(STAFF, TENANT_E)).every((m) => m.status === 'DELETED')).toBe(true)

    const purgeSpies = SYSTEMS.map((s) => vi.spyOn(adapterOf(s) as unknown as Record<string, AnyFn>, 'purgeTenantData'))
    try {
      const replay = await gov.deleteTenantSystems(
        { workflowKey: 'j5.delete', runId: 'del-e-3' },
        { tenantId: TENANT_E, requestId: reqId, reason: '注销租户戊' },
      )
      expect(replay.completed).toBe(true)
      expect(new Map(replay.deletedSystems.map((d) => [d.system, d.runId]))).toEqual(new Map(retry.deletedSystems.map((d) => [d.system, d.runId])))
      for (const spy of purgeSpies) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of purgeSpies) spy.mockRestore()
    }
    const delRows = await runRows(`request_id = $1`, [reqId])
    expect(delRows).toHaveLength(9)
    expect(delRows.every((r) => r.tenant_id === TENANT_E && r.action === 'DELETE' && r.status === 'SUCCEEDED')).toBe(true)
  })

  // ------------------------------------------------------------------ 低级发现（顺带）
  it('低-再开户：删除后对同一租户重新开户不因 ext_tenant_map_external_uq 冲突导致事务中止', async () => {
    let caught: unknown = null
    let res: Awaited<ReturnType<typeof gov.provisionTenantSystems>> | null = null
    try {
      res = await gov.provisionTenantSystems({ workflowKey: 'j5.provision', runId: 'prov-e-again' }, { tenantId: TENANT_E, requestId: REQ(40) })
    } catch (err) {
      caught = err
    }
    const msg = caught instanceof Error ? caught.message : String(caught ?? '')
    expect(msg).not.toMatch(/current transaction is aborted/i)
    expect(caught, `重新开户不应抛出未处理的数据库错误：${msg}`).toBeNull()
    expect(res).not.toBeNull()
    expect(res?.steps).toHaveLength(9)
    for (const s of res?.steps ?? []) expect(s.error ?? '').not.toMatch(/current transaction is aborted/i)
    const active = (await gov.listTenantMappings(STAFF, TENANT_E)).filter((m) => m.status === 'ACTIVE')
    if (res?.completed) {
      expect([...active.map((m) => m.system)].sort()).toEqual([...SYSTEMS])
    } else {
      expect(res?.steps.filter((s) => s.status === 'FAILED').every((s) => (s.error ?? '').trim().length > 0)).toBe(true)
    }
  })

  // ------------------------------------------------------------------ 发现 6（中）：J5-09 导出
  it('中-导出：exportTenantSystems 为 9 个系统逐个导出、写 EXPORT 执行记录与审计，不改映射不删数据；重放只生效一次；跨租户复用 requestId 被拒', async () => {
    const exportFn = (gov as unknown as Record<string, unknown>).exportTenantSystems
    expect(typeof exportFn, '缺少 exportTenantSystems（J5-09 导出编排）').toBe('function')
    const exportTenantSystems = (exportFn as AnyFn).bind(gov) as (
      sysCtx: { workflowKey: string; runId: string },
      input: { tenantId: string; requestId: string; reason?: string },
    ) => Promise<{ completed: boolean; exportedSystems: readonly { system: string; runId: string; artifactRef: string }[]; failedSystems: readonly string[] }>

    const reqId = REQ(50)
    const res = await exportTenantSystems({ workflowKey: 'j5.export', runId: 'exp-a-1' }, { tenantId: TENANT_A, requestId: reqId, reason: '商户申请导出数据' })
    expect(res.completed).toBe(true)
    expect(res.failedSystems).toEqual([])
    expect([...res.exportedSystems.map((e) => e.system)].sort()).toEqual([...SYSTEMS])
    for (const e of res.exportedSystems) {
      expect(e.artifactRef.trim().length).toBeGreaterThan(0)
      expect(e.artifactRef).not.toContain(TENANT_B)
    }
    expect(new Set(res.exportedSystems.map((e) => e.artifactRef)).size).toBe(9)

    const rows = await runRows('request_id = $1', [reqId])
    expect(rows).toHaveLength(9)
    expect(rows.every((r) => r.tenant_id === TENANT_A && r.action === 'EXPORT' && r.status === 'SUCCEEDED')).toBe(true)
    const refBySys = new Map(res.exportedSystems.map((e) => [e.system, e]))
    for (const r of rows) {
      expect(r.id).toBe(refBySys.get(r.system)?.runId)
      expect(r.external_ref).toBe(refBySys.get(r.system)?.artifactRef)
    }
    await t.db.asPlatform(STAFF, async (tx) => {
      const a = await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM audit_log WHERE action = 'j5.tenant.exported' AND tenant_id = $1`, [
        TENANT_A,
      ])
      expect(a.rows[0]?.count).toBe(1)
      const b = await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM audit_log WHERE action = 'j5.tenant.exported' AND tenant_id = $1`, [
        TENANT_B,
      ])
      expect(b.rows[0]?.count).toBe(0)
    })
    expect((await gov.listTenantMappings(STAFF, TENANT_A)).every((m) => m.status === 'ACTIVE')).toBe(true)
    expect(Object.values(await dataPresence(TENANT_A)).every(Boolean)).toBe(true)

    const replay = await exportTenantSystems(
      { workflowKey: 'j5.export', runId: 'exp-a-2' },
      { tenantId: TENANT_A, requestId: reqId, reason: '商户申请导出数据' },
    )
    expect(replay.completed).toBe(true)
    expect(new Map(replay.exportedSystems.map((e) => [e.system, e.runId]))).toEqual(new Map(res.exportedSystems.map((e) => [e.system, e.runId])))
    expect(await runRows('request_id = $1', [reqId])).toHaveLength(9)

    await expectOwnershipRejected(
      exportTenantSystems({ workflowKey: 'j5.export', runId: 'exp-b-hijack' }, { tenantId: TENANT_B, requestId: reqId, reason: '借用甲的导出号' }),
    )
    await expectOwnershipRejected(
      exportTenantSystems({ workflowKey: 'j5.export', runId: 'exp-b-hijack2' }, { tenantId: TENANT_B, requestId: REQ_PROV_B, reason: '复用开户号导出' }),
    )
    expect(await runRows(`tenant_id = $1 AND action = 'EXPORT'`, [TENANT_B])).toHaveLength(0)
  })

  // ------------------------------------------------------------------ 发现 4（中）：选型种子数据
  it('中-种子：9 个系统的版本、摘要、发布与锁定时间从 selfhosted-stack.json 派生，不是同一写死值', async () => {
    const specs = new Map(loadDefaultSelfHostedSpecs().map((s) => [s.key as string, s as unknown as Record<string, unknown>]))
    const rows = await t.db.asPlatform(STAFF, async (tx) => {
      const r = await tx.query<{
        key: string
        version: string | null
        image_digest: string | null
        version_released_at: Date | string | null
        pinned_at: Date | string | null
      }>(`SELECT key, version, image_digest, version_released_at, pinned_at FROM oss_component WHERE key = ANY($1::text[]) ORDER BY key`, [[...SYSTEMS]])
      return r.rows
    })
    expect(rows).toHaveLength(9)
    const releasedSet = new Set<number>()
    for (const row of rows) {
      const spec = specs.get(SPEC_KEY[row.key as SystemKey])
      expect(spec, `stack.json 缺少 ${row.key}`).toBeDefined()
      expect(row.version).toBe(spec?.upstreamVersion)
      const img = String(spec?.imageWithDigest ?? '')
      expect(row.image_digest).toBe(img.slice(img.indexOf('@sha256:') + 1))
      expect(row.version_released_at).not.toBeNull()
      expect(row.pinned_at).not.toBeNull()
      const released = new Date(row.version_released_at as string | Date).getTime()
      const pinned = new Date(row.pinned_at as string | Date).getTime()
      releasedSet.add(released)
      const ageDays = Math.round((pinned - released) / 86_400_000)
      expect(ageDays, `${row.key} 的锁定−发布天数应等于 releaseAgeDays`).toBe(spec?.releaseAgeDays)
    }
    expect(releasedSet.size, '9 个系统的发布时间不得是同一个写死值').toBeGreaterThan(1)
  })
})
