// FIX-M-J5 独立验收测试（非实现方编写，J2-03）：删除覆盖全部受管系统并逐个复核、外部调用逐步提交、季度复查时间以数据库 now() 为准。
// 对应交叉评审 docs/engineering/reviews/M-J5-cross-review.md 的“中-删除只遍历已有映射”“中-单个长事务”“低-复查时间可伪造”。
// 运行在进程内 PGlite 上（createTestDb({ engine: 'pglite' })），未在真实 PostgreSQL 验证；9 个系统是 builtin 内存实现与 sandbox，不是真实系统集成。
//
// 对实现者的接口约定（签名不变）：
//   - deleteTenantSystems 遍历全部受管系统（不只是已有映射的），每个系统 purgeTenantData 之后必须用 hasAnyTenantData 复核；
//     复核仍有数据算失败：该系统进 failedSystems、不进 deletedSystems、映射不置 DELETED、completed=false、不写 j5.tenant.deleted。
//   - 同一 requestId 重跑删除只补做失败的系统，已成功系统不再调用 purgeTenantData；j5.tenant.deleted 全程只写一次。
//   - 每个系统的步骤记录与映射逐步提交；后面系统出错（哪怕整个调用抛错）不得回滚前面已成功系统的 provision_run 与 ext_tenant_map。
//   - recordQuarterlyReview 的复查时间不得晚于数据库 now()：调用方传未来时间时按 now() 记录（不抛错）。
import { randomBytes } from 'node:crypto'
import { createAdapterSuite, type PlatformAdapterSuite, type TenantSystemLifecycle } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../src/index.ts'

const T_G = 'a6200000-0000-4000-8000-00000000000a'
const T_H = 'b6200000-0000-4000-8000-00000000000b'
const T_K = 'c6200000-0000-4000-8000-00000000000c'
const STAFF = 'e6200000-2222-4000-8000-000000000009'
const req = (n: number) => `d6200000-3333-4000-8000-${String(n).padStart(12, '0')}`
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

describe('FIX-M-J5 删除完整性、逐步提交与复查时间（PGlite）', () => {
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
  const allFalse = Object.fromEntries(ALL_SYSTEMS.map((k) => [k, false]))
  const allStatus = (s: string) => Object.fromEntries(ALL_SYSTEMS.map((k) => [k, s]))

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${T_G}','fix-j5-g','FIX J5 G Ltd','庚','MY','lighting','1.0'),
        ('${T_H}','fix-j5-h','FIX J5 H Ltd','辛','MY','lighting','1.0'),
        ('${T_K}','fix-j5-k','FIX J5 K Ltd','壬','MY','lighting','1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','fix-j5-staff2@platform.example','运维',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS');
      RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })

  afterAll(async () => {
    await t.close()
  })

  it('中-删除完整性：开户时 umami 外部已建出对象但调用抛错、没留映射，删除后 umami 也必须清空并出具凭证', async () => {
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    const spy = vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (tid: string, k: string) => {
      await orig(tid, k)
      throw new Error('模拟外部已建出对象但响应超时')
    })
    let provCompleted: boolean
    try {
      provCompleted = (await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pg' }, { tenantId: T_G, requestId: req(1) })).completed
    } finally {
      spy.mockRestore()
    }
    expect(provCompleted).toBe(false)
    expect(await suite.analytics.hasAnyTenantData(T_G)).toBe(true)
    expect((await gov.listTenantMappings(P, T_G)).some((m) => m.system === 'umami')).toBe(false)

    const d = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'dg' }, { tenantId: T_G, requestId: req(2), reason: '庚注销' })
    expect(await suite.analytics.hasAnyTenantData(T_G)).toBe(false)
    expect(await dataPresence(T_G)).toEqual(allFalse)
    const umami = d.deletedSystems.find((s) => s.system === 'umami')
    expect(umami).toBeDefined()
    expect(umami?.proofId.trim().length).toBeGreaterThan(0)
    expect(d.failedSystems).toEqual([])
    expect(d.completed).toBe(true)
    expect([...d.deletedSystems.map((s) => s.system)].sort()).toEqual(ALL_SYSTEMS)

    const umamiRun = await t.db.asPlatform(P, (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM provision_run WHERE tenant_id = $1 AND system = 'umami' AND action = 'DELETE' AND status = 'SUCCEEDED'`, [T_G]),
    )
    expect(umamiRun.rows.map((r) => r.id)).toEqual([umami?.runId])
  })

  it('中-删除复核：lago 清理后仍有数据（purge 不清）、chatwoot 复核报告仍有数据时 completed=false、两者进 failedSystems、不写删除审计；同 requestId 重跑只补做失败系统，最终完成且审计只写一次', async () => {
    expect((await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'ph' }, { tenantId: T_H, requestId: req(3) })).completed).toBe(true)

    const noopPurge = vi.spyOn(suite.billing, 'purgeTenantData').mockResolvedValue({ deletedCount: 0, proofId: `fake-proof-${randomBytes(4).toString('hex')}` })
    const stillThere = vi.spyOn(suite.inbox, 'hasAnyTenantData').mockResolvedValue(true)
    let first: Awaited<ReturnType<typeof gov.deleteTenantSystems>>
    try {
      first = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'dh-1' }, { tenantId: T_H, requestId: req(4), reason: '辛注销' })
    } finally {
      noopPurge.mockRestore()
      stillThere.mockRestore()
    }
    expect(first.completed).toBe(false)
    expect([...first.failedSystems].sort()).toEqual(['chatwoot', 'lago'])
    expect(first.deletedSystems.some((s) => s.system === 'lago' || s.system === 'chatwoot')).toBe(false)
    expect(await suite.billing.hasAnyTenantData(T_H)).toBe(true)
    const midMaps = await mappingStatuses(T_H)
    expect(midMaps.lago).not.toBe('DELETED')
    expect(midMaps.chatwoot).not.toBe('DELETED')
    expect(await auditCount(T_H, 'j5.tenant.deleted')).toBe(0)

    const otherPurgeSpies = SYSTEM_ADAPTERS.filter(([k]) => k !== 'lago' && k !== 'chatwoot').map(([, pick]) => vi.spyOn(pick(suite), 'purgeTenantData'))
    try {
      const second = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'dh-2' }, { tenantId: T_H, requestId: req(4), reason: '辛注销' })
      expect(second.completed).toBe(true)
      expect(second.failedSystems).toEqual([])
      expect([...second.deletedSystems.map((s) => s.system)].sort()).toEqual(ALL_SYSTEMS)
      for (const s of otherPurgeSpies) expect(s).not.toHaveBeenCalled()

      const third = await gov.deleteTenantSystems({ workflowKey: 'fix.d', runId: 'dh-3' }, { tenantId: T_H, requestId: req(4), reason: '辛注销' })
      expect(third.completed).toBe(true)
      expect(new Set(third.deletedSystems.map((s) => s.runId))).toEqual(new Set(second.deletedSystems.map((s) => s.runId)))
      for (const s of otherPurgeSpies) expect(s).not.toHaveBeenCalled()
    } finally {
      for (const s of otherPurgeSpies) s.mockRestore()
    }
    expect(await dataPresence(T_H)).toEqual(allFalse)
    expect(await mappingStatuses(T_H)).toEqual(allStatus('DELETED'))
    expect(await auditCount(T_H, 'j5.tenant.deleted')).toBe(1)
  })

  it('中-逐步提交：第 5 个被调用的系统返回非法外部编号导致出错时，前 4 个已成功系统的 PROVISION 步骤与 ACTIVE 映射不被回滚', async () => {
    const callOrder: string[] = []
    const spies = SYSTEM_ADAPTERS.map(([key, pick]) => {
      const adapter = pick(suite)
      const orig = adapter.provisionTenant.bind(adapter)
      return vi.spyOn(adapter, 'provisionTenant').mockImplementation(async (tid: string, k: string) => {
        callOrder.push(key)
        if (callOrder.length === 5) return { externalOrgId: '' }
        return orig(tid, k)
      })
    })
    try {
      await gov.provisionTenantSystems({ workflowKey: 'fix.p', runId: 'pk' }, { tenantId: T_K, requestId: req(5) }).catch((e: unknown) => e)
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(callOrder.length).toBeGreaterThanOrEqual(5)
    const committedBefore = callOrder.slice(0, 4)

    const runs = await t.db.asPlatform(P, (tx) =>
      tx.query<{ system: string; status: string }>(
        `SELECT system, status FROM provision_run WHERE tenant_id = $1 AND request_id = $2 AND action = 'PROVISION'`,
        [T_K, req(5)],
      ),
    )
    const runBySystem = Object.fromEntries(runs.rows.map((r) => [r.system, r.status]))
    const maps = await mappingStatuses(T_K)
    for (const sys of committedBefore) {
      expect(runBySystem[sys], `${sys} 的 PROVISION 步骤应已提交`).toBe('SUCCEEDED')
      expect(maps[sys], `${sys} 的映射应已提交`).toBe('ACTIVE')
    }
    const broken = callOrder[4] as string
    expect(maps[broken]).toBeUndefined()
    expect(runBySystem[broken]).not.toBe('SUCCEEDED')
  })

  it('低-复查时间：recordQuarterlyReview 传 2099 年的 reviewedAt 时按数据库 now() 记录，库里不留未来时间', async () => {
    const before = Date.now()
    const res = await gov.recordQuarterlyReview(P, {
      componentKey: 'lago',
      reviewNote: '季度复查：试图写入未来时间',
      reviewedAt: new Date('2099-01-01T00:00:00.000Z'),
    })
    const after = Date.now()
    expect(res.lastReviewedAt.getTime()).toBeGreaterThanOrEqual(before - 5 * 60_000)
    expect(res.lastReviewedAt.getTime()).toBeLessThanOrEqual(after + 5 * 60_000)

    const row = await t.db.asPlatform(P, (tx) =>
      tx.query<{ not_future: boolean; age_ok: boolean }>(
        `SELECT last_reviewed_at <= now() + interval '5 minutes' AS not_future,
                last_reviewed_at >= now() - interval '5 minutes' AS age_ok
           FROM oss_component WHERE key = 'lago'`,
      ),
    )
    expect(row.rows[0]).toEqual({ not_future: true, age_ok: true })
  })
})
