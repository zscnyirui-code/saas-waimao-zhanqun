// M-J5 交叉评审复现探针（PGlite，只读演示）：cd packages/oss-governance && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j5
import { createAdapterSuite } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService } from '../../../../packages/oss-governance/src/index.ts'

const A = 'a5000000-0000-4000-8000-00000000000a'
const B = 'b5000000-0000-4000-8000-00000000000b'
const C = 'c5000000-0000-4000-8000-00000000000c'
const STAFF = 'e5000000-2222-4000-8000-000000000009'
const R = (n: number) => `d5000000-3333-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: '复现交叉评审' }

describe('M-J5 repro', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: 'x-secret-for-local' })
  let gov: ReturnType<typeof createPgOssGovernanceService>
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${A}','j5-repro-a','A Ltd','甲','MY','lighting','1.0'),('${B}','j5-repro-b','B Ltd','乙','MY','lighting','1.0'),('${C}','j5-repro-c','C Ltd','丙','MY','lighting','1.0');
      INSERT INTO user_account (id,email,display_name,email_verified_at) VALUES ('${STAFF}','s@p.example','s',now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS'); RESET ROLE;`)
    gov = createPgOssGovernanceService({ db: t.db, suite })
    await gov.seedComponentRegistry(P)
  })
  afterAll(async () => { await t.close() })

  it('F1: DELETE 复用 PROVISION 的 requestId -> 不清理却 completed', async () => {
    const p = await gov.provisionTenantSystems({ workflowKey: 'j5.p', runId: 'p1' }, { tenantId: A, requestId: R(1) })
    expect(p.completed).toBe(true)
    const d = await gov.deleteTenantSystems({ workflowKey: 'j5.d', runId: 'd1' }, { tenantId: A, requestId: R(1), reason: '注销测试' })
    console.log('F1 delete', JSON.stringify({ completed: d.completed, n: d.deletedSystems.length, sample: d.deletedSystems[0] }))
    const still = await Promise.all([suite.auth, suite.modelGateway, suite.billing].map((a) => a.hasAnyTenantData(A)))
    const maps = await gov.listTenantMappings(P, A)
    const audit = await t.db.asPlatform(P, (tx) => tx.query<{ c: number }>(`SELECT count(*)::int c FROM audit_log WHERE action='j5.tenant.deleted' AND tenant_id=$1`, [A]))
    console.log('F1 dataStill', still, 'mapStatus', [...new Set(maps.map((m) => m.status))], 'auditDeleted', audit.rows[0]?.c)
  })

  it('F2: SUSPEND 后用同一 requestId RESUME -> 不恢复却 completed', async () => {
    const s = await gov.transitionTenantSystems({ workflowKey: 'j5.t', runId: 's1' }, { tenantId: B, requestId: R(2), action: 'SUSPEND', reason: 'x' }).catch((e) => e)
    // B 尚未开户，先开户
    await gov.provisionTenantSystems({ workflowKey: 'j5.p', runId: 'p2' }, { tenantId: B, requestId: R(3) })
    const s2 = await gov.transitionTenantSystems({ workflowKey: 'j5.t', runId: 's2' }, { tenantId: B, requestId: R(4), action: 'SUSPEND', reason: '风控' })
    const r = await gov.transitionTenantSystems({ workflowKey: 'j5.t', runId: 'r1' }, { tenantId: B, requestId: R(4), action: 'RESUME' })
    const maps = await gov.listTenantMappings(P, B)
    console.log('F2', JSON.stringify({ suspend: s2.completed, resume: r.completed, updated: r.updatedSystems.length, statuses: [...new Set(maps.map((m) => m.status))] }))
  })

  it('F3: 租户 C 用租户 B 的 DELETE requestId -> 拿 B 的凭证算完成', async () => {
    await gov.provisionTenantSystems({ workflowKey: 'j5.p', runId: 'p3' }, { tenantId: C, requestId: R(5) })
    const dB = await gov.deleteTenantSystems({ workflowKey: 'j5.d', runId: 'd2' }, { tenantId: B, requestId: R(6), reason: 'B 注销' })
    const dC = await gov.deleteTenantSystems({ workflowKey: 'j5.d', runId: 'd3' }, { tenantId: C, requestId: R(6), reason: 'C 注销' })
    const cStill = await suite.auth.hasAnyTenantData(C)
    const mapsC = await gov.listTenantMappings(P, C)
    console.log('F3', JSON.stringify({ bCompleted: dB.completed, cCompleted: dC.completed, cDeleted: dC.deletedSystems.length, cDataStillInLogto: cStill, cMapStatus: [...new Set(mapsC.map((m) => m.status))], sameRun: dC.deletedSystems[0]?.runId === dB.deletedSystems[0]?.runId }))
  })

  it('F4: 开户失败（外部已建出对象但超时）的系统没有映射 -> 删除跳过它仍 completed', async () => {
    const D = 'f5000000-0000-4000-8000-00000000000f'
    await t.admin.exec(`SET ROLE app_platform; INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('${D}','j5-repro-d','D','丁','MY','lighting','1.0'); RESET ROLE;`)
    const orig = suite.analytics.provisionTenant.bind(suite.analytics)
    const spy = vi.spyOn(suite.analytics, 'provisionTenant').mockImplementationOnce(async (tid: string, k: string) => { await orig(tid, k); throw new Error('超时') })
    const p = await gov.provisionTenantSystems({ workflowKey: 'j5.p', runId: 'p4' }, { tenantId: D, requestId: R(7) })
    spy.mockRestore()
    const d = await gov.deleteTenantSystems({ workflowKey: 'j5.d', runId: 'd4' }, { tenantId: D, requestId: R(8), reason: 'D 注销' })
    console.log('F4', JSON.stringify({ provCompleted: p.completed, delCompleted: d.completed, deleted: d.deletedSystems.length, umamiStillHasData: await suite.analytics.hasAnyTenantData(D) }))
    // 无映射租户
    const E = 'f6000000-0000-4000-8000-00000000000f'
    await t.admin.exec(`SET ROLE app_platform; INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('${E}','j5-repro-e','E','戊','MY','lighting','1.0'); RESET ROLE;`)
    const e = await gov.deleteTenantSystems({ workflowKey: 'j5.d', runId: 'd5' }, { tenantId: E, requestId: R(9), reason: 'E 注销' })
    console.log('F4b empty', JSON.stringify(e))
  })

  it('F5: 季度复查时间可由调用方任意填未来时间', async () => {
    await gov.recordQuarterlyReview(P, { componentKey: 'lago', reviewNote: 'x', reviewedAt: new Date('2099-01-01') })
    const due = await gov.listComponentsDueForReview(P, 90)
    console.log('F5 lagoDue', due.some((d) => d.key === 'lago'))
  })
})
