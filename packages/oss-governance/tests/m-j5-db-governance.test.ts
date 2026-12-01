import { createAdapterSuite } from '@platform/adapters'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { flattenMessages, MESSAGES } from '@platform/i18n'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPgOssGovernanceService, loadDefaultSelfHostedSpecs } from '../src/index.ts'

const TENANT_A = 'a5000000-0000-4000-8000-00000000000a'
const TENANT_B = 'b5000000-0000-4000-8000-00000000000b'
const USER_A = 'a5000000-1111-4000-8000-00000000000a'
const USER_B = 'b5000000-1111-4000-8000-00000000000b'
const STAFF_ID = 'e5000000-2222-4000-8000-000000000009'

const REQ_PROV_A = 'a5000000-3333-4000-8000-000000000001'
const REQ_PROV_B = 'b5000000-3333-4000-8000-000000000002'
const REQ_SUSP_A = 'a5000000-3333-4000-8000-000000000003'
const REQ_RESM_A = 'a5000000-3333-4000-8000-000000000004'
const REQ_RECN_A1 = 'a5000000-3333-4000-8000-000000000005'
const REQ_RECN_A2 = 'a5000000-3333-4000-8000-000000000006'
const REQ_DEL_A = 'a5000000-3333-4000-8000-000000000007'
const REQ_DEL_B = 'b5000000-3333-4000-8000-000000000008'

const EXPECTED_ADOPTED_SYSTEMS = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami'] as const

const VALID_TEST_DIGEST = `sha256:${'a1b2c3d4'.repeat(8)}`

interface LifecycleAdapterHandle {
  readonly path: string
  readonly adapter: {
    provisionTenant: (...args: unknown[]) => unknown
    hasAnyTenantData: (tenantId: string) => boolean | Promise<boolean>
  }
}

function collectLifecycleAdapters(root: unknown): LifecycleAdapterHandle[] {
  const visited = new Set<object>()
  const handles: LifecycleAdapterHandle[] = []

  const walk = (node: unknown, path: string, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 4) return
    if (visited.has(node)) return
    visited.add(node)

    if (node instanceof Map) {
      for (const [k, v] of node.entries()) {
        walk(v, path ? `${path}.${String(k)}` : String(k), depth + 1)
      }
      return
    }

    const record = node as Record<string, unknown>
    if (typeof record.provisionTenant === 'function' && typeof record.hasAnyTenantData === 'function') {
      handles.push({
        path,
        adapter: record as unknown as LifecycleAdapterHandle['adapter'],
      })
      return
    }

    for (const [k, v] of Object.entries(record)) {
      walk(v, path ? `${path}.${k}` : k, depth + 1)
    }
  }

  walk(root, '', 0)
  return handles
}

function findTargetAdapter(handles: readonly LifecycleAdapterHandle[], preferredKey: string): LifecycleAdapterHandle {
  const matched = handles.find((h) => {
    if (h.path.toLowerCase().includes(preferredKey)) return true
    const values = Object.values(h.adapter as unknown as Record<string, unknown>)
    return values.some((v) => typeof v === 'string' && v.toLowerCase().includes(preferredKey))
  })
  const selected = matched ?? handles[0]
  if (!selected) {
    throw new Error('未在 AdapterSuite 中找到具备租户生命周期方法的开源系统适配器')
  }
  return selected
}

describe('M-J5 开源组件选用与治理真库验收套件', () => {
  let t: TestDb
  const suite = createAdapterSuite({ signingSecret: 'test-secret-for-local' })
  let gov: ReturnType<typeof createPgOssGovernanceService>

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${TENANT_A}', 'j5-gov-tenant-a', 'J5 Governance Tenant A Ltd', '开源治理验收租户甲', 'MY', 'lighting', '1.0'),
        ('${TENANT_B}', 'j5-gov-tenant-b', 'J5 Governance Tenant B Ltd', '开源治理验收租户乙', 'SG', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${USER_A}', 'j5-owner-a@example.com', '租户甲所有者', now()),
        ('${USER_B}', 'j5-owner-b@example.com', '租户乙所有者', now()),
        ('${STAFF_ID}', 'j5-ops-staff@platform.example', '平台治理运维员工', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_A}', '${USER_A}', 'OWNER'),
        ('${TENANT_B}', '${USER_B}', 'OWNER');
      INSERT INTO staff_account (user_id, role) VALUES
        ('${STAFF_ID}', 'OPERATIONS');
      RESET ROLE;
    `)
    gov = createPgOssGovernanceService({ db: t.db, suite })
  })

  afterAll(async () => {
    await t.close()
  })

  it('seedComponentRegistry 幂等初始化 9 个 R1 自托管系统、嵌入库 puck、被拒 dify 与 R3 候选 postiz 并记录审计日志', async () => {
    const first = await gov.seedComponentRegistry({
      staffId: STAFF_ID,
      reason: '初始化开源组件台账',
    })

    expect(first.upsertedCount).toBeGreaterThanOrEqual(12)
    expect([...first.adoptedSystems].sort()).toEqual([...EXPECTED_ADOPTED_SYSTEMS])

    const second = await gov.seedComponentRegistry({
      staffId: STAFF_ID,
      reason: '重复初始化开源组件台账校验幂等性',
    })
    expect([...second.adoptedSystems].sort()).toEqual([...EXPECTED_ADOPTED_SYSTEMS])

    await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验开源组件台账落库状态与审计日志' }, async (tx) => {
      const compRes = await tx.query<{
        key: string
        kind: string
        status: string
        phase: string | null
        license_class: string
        image_digest: string | null
        excluded_paths: string[]
      }>(
        `SELECT key, kind, status, phase, license_class, image_digest, excluded_paths
           FROM oss_component
          ORDER BY key`,
      )
      const byKey = new Map(compRes.rows.map((r) => [r.key, r]))

      for (const sysKey of EXPECTED_ADOPTED_SYSTEMS) {
        const row = byKey.get(sysKey)
        expect(row, `缺少 R1 自托管系统 ${sysKey}`).toBeDefined()
        expect(row?.kind).toBe('SYSTEM')
        expect(row?.status).toBe('ADOPTED')
        expect(row?.image_digest).toMatch(/^sha256:[0-9a-f]{64}$/)
      }

      expect(byKey.get('litellm')?.excluded_paths.some((p) => p.toLowerCase().includes('enterprise'))).toBe(true)
      expect(byKey.get('chatwoot')?.excluded_paths.some((p) => p.toLowerCase().includes('enterprise'))).toBe(true)

      const puck = byKey.get('puck')
      expect(puck).toBeDefined()
      expect(puck?.kind).toBe('LIBRARY')
      expect(puck?.status).toBe('ADOPTED')

      const dify = byKey.get('dify')
      expect(dify).toBeDefined()
      expect(dify?.status).toBe('REJECTED')
      expect(dify?.license_class).toBe('FORBIDDEN')

      const postiz = byKey.get('postiz')
      expect(postiz).toBeDefined()
      expect(postiz?.status).toBe('CANDIDATE')
      expect(postiz?.phase).toBe('R3')

      const auditRes = await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM audit_log WHERE action = 'j5.catalog.seeded'`)
      expect(auditRes.rows[0]?.count).toBeGreaterThanOrEqual(1)
    })
  })

  it('registerComponentDecision 支持正常登记候选与不予采用的选型记录并准确归类许可证（J5-01 / J5-15）', async () => {
    const candidateRes = await gov.registerComponentDecision(
      { staffId: STAFF_ID, reason: '登记 R2 站内检索候选开源组件选型' },
      {
        key: 'test-meilisearch',
        name: 'Meilisearch',
        capability: '站内全文检索',
        kind: 'SYSTEM',
        status: 'CANDIDATE',
        phase: 'R2',
        purpose: '评估多语种产品目录站内全文搜索',
        repoUrl: 'https://github.com/meilisearch/meilisearch',
        licenseSpdx: 'MIT',
        stars: 48000,
        tenantModel: '按索引前缀与 Tenant Token 隔离',
        decisionReason: '高星 MIT 检索系统，列入 R2 候选验证',
      },
    )
    expect(candidateRes.id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(candidateRes.licenseClass).toBe('PERMISSIVE')

    const rejectedRes = await gov.registerComponentDecision(
      { staffId: STAFF_ID, reason: '登记因许可证受限被拒的工作流组件' },
      {
        key: 'test-n8n',
        name: 'n8n',
        capability: '自动化工作流编排',
        kind: 'SYSTEM',
        status: 'REJECTED',
        repoUrl: 'https://github.com/n8n-io/n8n',
        licenseSpdx: 'BUSL-1.1',
        stars: 52000,
        tenantModel: '社区版限制多租户商业托管',
        decisionReason: '许可证禁止多租户 SaaS 对外商业托管，改用 Trigger.dev',
      },
    )
    expect(rejectedRes.id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(rejectedRes.licenseClass).toBe('FORBIDDEN')
  })

  it('registerComponentDecision 拦截禁用许可采用、AGPL 嵌入库、未满 14 天版本及无补丁仓库的二开组件（J5-02/03/05/12）', async () => {
    const ctx = { staffId: STAFF_ID, reason: '测试开源组件准入闸门拦截规则' }
    const released20DaysAgo = new Date('2026-10-01T00:00:00.000Z')
    const pinnedAtValid = new Date('2026-10-25T00:00:00.000Z')

    // J5-02：禁止采用 BUSL-1.1 等 FORBIDDEN 许可证组件
    await expect(
      gov.registerComponentDecision(ctx, {
        key: 'test-forbidden-adopted',
        name: 'Forbidden Adopted System',
        capability: '测试禁用许可拦截',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        phase: 'R1',
        purpose: '验证 BUSL-1.1 无法设为 ADOPTED',
        repoUrl: 'https://github.com/example/forbidden-oss',
        licenseSpdx: 'BUSL-1.1',
        decisionReason: '违规采用测试',
        version: '1.2.0',
        versionReleasedAt: released20DaysAgo,
        imageDigest: VALID_TEST_DIGEST,
        pinnedAt: pinnedAtValid,
        stateful: true,
        maxDataLevel: 'INTERNAL',
        owner: 'platform-arch',
        exitPlan: '回退至内置实现',
      }),
    ).rejects.toThrow()

    // J5-03：AGPL-3.0-only 等传染性许可证严禁作为嵌入库 LIBRARY 引入
    await expect(
      gov.registerComponentDecision(ctx, {
        key: 'test-agpl-library',
        name: 'AGPL Embedded Library',
        capability: 'PDF 渲染库',
        kind: 'LIBRARY',
        status: 'CANDIDATE',
        repoUrl: 'https://github.com/example/agpl-pdf-lib',
        licenseSpdx: 'AGPL-3.0-only',
        decisionReason: '测试 AGPL 作为 LIBRARY 入库拦截',
      }),
    ).rejects.toThrow()

    // J5-05：首次锁定或升级版本距发布时间不满 14 天冷静期（仅 5 天）严禁采用
    await expect(
      gov.registerComponentDecision(ctx, {
        key: 'test-unaged-version',
        name: 'Too Fresh Component',
        capability: '日志采集',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        phase: 'R1',
        purpose: '验证未满 14 天版本拦截',
        repoUrl: 'https://github.com/example/too-fresh',
        licenseSpdx: 'Apache-2.0',
        decisionReason: '测试版本冷静期门禁',
        version: '2.0.0',
        versionReleasedAt: new Date('2026-11-20T00:00:00.000Z'),
        imageDigest: VALID_TEST_DIGEST,
        pinnedAt: new Date('2026-11-25T00:00:00.000Z'),
        stateful: false,
        maxDataLevel: 'INTERNAL',
        owner: 'platform-sec',
        exitPlan: '切回标准 stdout 收集器',
      }),
    ).rejects.toThrow()

    // J5-12：改过源码（isPatched: true）但未提供公开补丁仓库地址（patchRepoUrl）必须拒绝
    await expect(
      gov.registerComponentDecision(ctx, {
        key: 'test-patched-no-repo',
        name: 'Patched Without Repo',
        capability: '消息队列客户端',
        kind: 'SYSTEM',
        status: 'CANDIDATE',
        repoUrl: 'https://github.com/example/patched-oss',
        licenseSpdx: 'MIT',
        isPatched: true,
        decisionReason: '测试二开补丁缺少补丁仓库地址拦截',
      }),
    ).rejects.toThrow()
  })

  it('recordQuarterlyReview 与 listComponentsDueForReview 支持到期筛查、更新复查时间并写入审计日志（J5-13）', async () => {
    const ctx = { staffId: STAFF_ID, reason: '执行季度开源组件安全与许可复查' }
    const staleDate = new Date(Date.now() - 105 * 24 * 60 * 60 * 1000)

    await gov.recordQuarterlyReview(ctx, {
      componentKey: 'logto',
      reviewNote: '历史季度复查基线记录',
      reviewedAt: staleDate,
    })

    const dueBefore = await gov.listComponentsDueForReview(ctx, 90)
    expect(dueBefore.some((item) => item.key === 'logto')).toBe(true)

    const freshDate = new Date()
    const reviewRes = await gov.recordQuarterlyReview(ctx, {
      componentKey: 'logto',
      reviewNote: '2026Q4 复查通过：上游提交活跃、MPL-2.0 许可未变、无未修高危安全通告',
      reviewedAt: freshDate,
    })

    expect(reviewRes.key).toBe('logto')
    expect(reviewRes.lastReviewedAt).toBeInstanceOf(Date)

    const dueAfter = await gov.listComponentsDueForReview(ctx, 90)
    expect(dueAfter.some((item) => item.key === 'logto')).toBe(false)

    await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验季度复查审计日志记录' }, async (tx) => {
      const auditRes = await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM audit_log WHERE action = 'j5.component.reviewed'`)
      expect(auditRes.rows[0]?.count).toBeGreaterThanOrEqual(1)
    })
  })

  it('provisionTenantSystems 支持单系统故障记录并在同一 requestId 重跑时仅重试失败步骤补齐映射（J5-08）', async () => {
    const handles = collectLifecycleAdapters(suite)
    expect(handles.length).toBeGreaterThanOrEqual(9)
    const target = findTargetAdapter(handles, 'umami')

    const failOnceSpy = vi.spyOn(target.adapter, 'provisionTenant').mockRejectedValueOnce(new Error('模拟外部系统瞬时连接超时'))

    const firstRun = await gov.provisionTenantSystems(
      { workflowKey: 'j5.provision', runId: 'run-prov-a-1' },
      { tenantId: TENANT_A, requestId: REQ_PROV_A, requestedBy: USER_A },
    )

    expect(firstRun.completed).toBe(false)
    expect(firstRun.steps).toHaveLength(9)

    const failedSteps = firstRun.steps.filter((s) => s.status === 'FAILED')
    const succeededSteps = firstRun.steps.filter((s) => s.status === 'SUCCEEDED')
    expect(failedSteps).toHaveLength(1)
    expect(succeededSteps).toHaveLength(8)
    expect(failedSteps[0]?.attempts).toBe(1)
    expect(failedSteps[0]?.error).toContain('模拟外部系统瞬时连接超时')
    const failedSystemKey = failedSteps[0]?.system

    // 监控其余适配器在第二次幂等重跑时不会重复执行 provisionTenant
    const otherSpies = handles.filter((h) => h.adapter !== target.adapter).map((h) => vi.spyOn(h.adapter, 'provisionTenant'))

    try {
      const retryRun = await gov.provisionTenantSystems(
        { workflowKey: 'j5.provision', runId: 'run-prov-a-2' },
        { tenantId: TENANT_A, requestId: REQ_PROV_A, requestedBy: USER_A },
      )

      expect(retryRun.completed).toBe(true)
      expect(retryRun.steps).toHaveLength(9)
      expect(retryRun.steps.every((s) => s.status === 'SUCCEEDED')).toBe(true)

      const retriedStep = retryRun.steps.find((s) => s.system === failedSystemKey)
      expect(retriedStep?.attempts).toBe(2)
      expect(retriedStep?.externalId?.trim().length).toBeGreaterThan(0)

      for (const s of retryRun.steps.filter((step) => step.system !== failedSystemKey)) {
        expect(s.attempts).toBe(1)
      }

      for (const spy of otherSpies) {
        expect(spy).not.toHaveBeenCalled()
      }
    } finally {
      failOnceSpy.mockRestore()
      for (const spy of otherSpies) {
        spy.mockRestore()
      }
    }

    const mappings = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户甲跨系统开户映射完整性' }, TENANT_A)
    expect(mappings).toHaveLength(9)
    expect([...mappings.map((m) => m.system)].sort()).toEqual([...EXPECTED_ADOPTED_SYSTEMS])
    expect(mappings.every((m) => m.status === 'ACTIVE')).toBe(true)

    await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验租户甲开户审计日志' }, async (tx) => {
      const auditRes = await tx.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM audit_log WHERE action = 'j5.tenant.provisioned' AND tenant_id = $1`,
        [TENANT_A],
      )
      expect(auditRes.rows[0]?.count).toBeGreaterThanOrEqual(1)
    })
  })

  it('provisionTenantSystems 为第二租户独立完成全量 9 个系统开户且外部对象编号与第一租户互不冲突', async () => {
    const resB = await gov.provisionTenantSystems(
      { workflowKey: 'j5.provision', runId: 'run-prov-b' },
      { tenantId: TENANT_B, requestId: REQ_PROV_B, requestedBy: USER_B },
    )

    expect(resB.completed).toBe(true)
    expect(resB.steps).toHaveLength(9)
    expect(resB.steps.every((s) => s.status === 'SUCCEEDED' && s.attempts === 1)).toBe(true)

    const mapA = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '读取租户甲映射作跨租户比对' }, TENANT_A)
    const mapB = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '读取租户乙映射作跨租户比对' }, TENANT_B)
    expect(mapB).toHaveLength(9)

    for (const sysKey of EXPECTED_ADOPTED_SYSTEMS) {
      const entryA = mapA.find((m) => m.system === sysKey)
      const entryB = mapB.find((m) => m.system === sysKey)
      expect(entryA?.externalId).toBeTruthy()
      expect(entryB?.externalId).toBeTruthy()
      expect(entryA?.externalId).not.toBe(entryB?.externalId)
    }
  })

  it('transitionTenantSystems 支持跨 9 个系统批量停用（SUSPEND）与恢复（RESUME）并留存审计与编排凭证', async () => {
    const suspendRes = await gov.transitionTenantSystems(
      { workflowKey: 'j5.transition', runId: 'run-susp-a' },
      { tenantId: TENANT_A, requestId: REQ_SUSP_A, action: 'SUSPEND', reason: '风控核查期间临时冻结外部系统' },
    )
    expect(suspendRes.completed).toBe(true)
    expect([...suspendRes.updatedSystems].sort()).toEqual([...EXPECTED_ADOPTED_SYSTEMS])

    const afterSuspend = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户甲停用后外部映射状态' }, TENANT_A)
    expect(afterSuspend).toHaveLength(9)
    expect(afterSuspend.every((m) => m.status === 'SUSPENDED')).toBe(true)

    const resumeRes = await gov.transitionTenantSystems(
      { workflowKey: 'j5.transition', runId: 'run-resm-a' },
      { tenantId: TENANT_A, requestId: REQ_RESM_A, action: 'RESUME', reason: '风控核查通过恢复外部系统' },
    )
    expect(resumeRes.completed).toBe(true)
    expect([...resumeRes.updatedSystems].sort()).toEqual([...EXPECTED_ADOPTED_SYSTEMS])

    const afterResume = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户甲恢复后外部映射状态' }, TENANT_A)
    expect(afterResume).toHaveLength(9)
    expect(afterResume.every((m) => m.status === 'ACTIVE')).toBe(true)

    await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验停用与恢复编排步骤及审计日志' }, async (tx) => {
      const runs = await tx.query<{ action: string; count: number }>(
        `SELECT action, count(*)::int AS count
           FROM provision_run
          WHERE tenant_id = $1 AND action IN ('SUSPEND', 'RESUME') AND status = 'SUCCEEDED'
          GROUP BY action`,
        [TENANT_A],
      )
      const counts = new Map(runs.rows.map((r) => [r.action, r.count]))
      expect(counts.get('SUSPEND')).toBe(9)
      expect(counts.get('RESUME')).toBe(9)

      const auditRes = await tx.query<{ count: number }>(`SELECT count(*)::int AS count FROM audit_log WHERE tenant_id = $1 AND action LIKE 'j5.%'`, [TENANT_A])
      expect(auditRes.rows[0]?.count).toBeGreaterThanOrEqual(3)
    })
  })

  it('reconcileTenantSystems 核对适配器 hasAnyTenantData 并准确回写 MATCH 与 MISSING 对账结论（J5-08）', async () => {
    const allMatch = await gov.reconcileTenantSystems({ workflowKey: 'j5.reconcile', runId: 'run-recn-a-1' }, { tenantId: TENANT_A, requestId: REQ_RECN_A1 })
    expect(allMatch).toHaveLength(9)
    expect(allMatch.every((r) => r.reconcileResult === 'MATCH')).toBe(true)

    const handles = collectLifecycleAdapters(suite)
    const target = findTargetAdapter(handles, 'umami')
    const sample = target.adapter.hasAnyTenantData(TENANT_A)
    const isPromiseReturn = sample instanceof Promise
    if (isPromiseReturn) await sample

    const driftSpy = vi.spyOn(target.adapter, 'hasAnyTenantData').mockImplementationOnce(() => (isPromiseReturn ? Promise.resolve(false) : false))

    try {
      const withMissing = await gov.reconcileTenantSystems(
        { workflowKey: 'j5.reconcile', runId: 'run-recn-a-2' },
        { tenantId: TENANT_A, requestId: REQ_RECN_A2 },
      )
      expect(withMissing).toHaveLength(9)
      const missingItems = withMissing.filter((r) => r.reconcileResult === 'MISSING')
      const matchItems = withMissing.filter((r) => r.reconcileResult === 'MATCH')
      expect(missingItems).toHaveLength(1)
      expect(matchItems).toHaveLength(8)

      await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验对账漂移写回 ext_tenant_map' }, async (tx) => {
        const dbMap = await tx.query<{ system: string; reconcile_result: string | null }>(
          `SELECT system, reconcile_result FROM ext_tenant_map WHERE tenant_id = $1`,
          [TENANT_A],
        )
        expect(dbMap.rows.filter((r) => r.reconcile_result === 'MISSING')).toHaveLength(1)
        expect(dbMap.rows.filter((r) => r.reconcile_result === 'MATCH')).toHaveLength(8)
      })
    } finally {
      driftSpy.mockRestore()
    }
  })

  it('deleteTenantSystems 级联清除目标租户全部 9 个系统数据并留存凭证，且零影响其他租户数据（J5-09）', async () => {
    const delRes = await gov.deleteTenantSystems(
      { workflowKey: 'j5.delete', runId: 'run-del-a' },
      { tenantId: TENANT_A, requestId: REQ_DEL_A, reason: '租户甲申请注销并彻底清理外部系统数据' },
    )

    expect(delRes.completed).toBe(true)
    expect(delRes.failedSystems).toEqual([])
    expect(delRes.deletedSystems).toHaveLength(9)
    for (const item of delRes.deletedSystems) {
      expect(item.proofId.trim().length).toBeGreaterThan(0)
      expect(item.runId).toMatch(/^[0-9a-f-]{36}$/i)
    }

    const handles = collectLifecycleAdapters(suite)
    let activeTenantBCount = 0
    for (const h of handles) {
      const hasA = await Promise.resolve(h.adapter.hasAnyTenantData(TENANT_A))
      expect(hasA).toBe(false)
      const hasB = await Promise.resolve(h.adapter.hasAnyTenantData(TENANT_B))
      if (hasB) activeTenantBCount += 1
    }
    expect(activeTenantBCount).toBe(9)

    const mapA = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户甲删除后映射状态' }, TENANT_A)
    expect(mapA).toHaveLength(9)
    expect(mapA.every((m) => m.status === 'DELETED')).toBe(true)

    const mapB = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户乙映射未受甲删除波及' }, TENANT_B)
    expect(mapB).toHaveLength(9)
    expect(mapB.every((m) => m.status === 'ACTIVE')).toBe(true)

    await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验租户甲删除编排记录与审计凭证' }, async (tx) => {
      const delRuns = await tx.query<{ count: number }>(
        `SELECT count(*)::int AS count
           FROM provision_run
          WHERE tenant_id = $1 AND action = 'DELETE' AND status = 'SUCCEEDED'`,
        [TENANT_A],
      )
      expect(delRuns.rows[0]?.count).toBe(9)
    })
  })

  it('已退出（RETIRED）但仍存有历史租户映射的系统在执行 deleteTenantSystems 时照常清理并留存凭证（J5-09）', async () => {
    await t.db.asPlatform({ staffId: STAFF_ID, reason: '将 umami 标记为已退出系统以验证历史数据清理' }, async (tx) => {
      await tx.query(`UPDATE oss_component SET status = 'RETIRED' WHERE key = 'umami'`)
    })

    const delResB = await gov.deleteTenantSystems(
      { workflowKey: 'j5.delete', runId: 'run-del-b' },
      { tenantId: TENANT_B, requestId: REQ_DEL_B, reason: '验证含已退出系统在内的全量租户数据级联删除' },
    )

    expect(delResB.completed).toBe(true)
    expect(delResB.failedSystems).toEqual([])
    expect(delResB.deletedSystems).toHaveLength(9)

    const retiredDeleted = delResB.deletedSystems.find((s) => s.system === 'umami')
    expect(retiredDeleted).toBeDefined()
    expect(retiredDeleted?.proofId.trim().length).toBeGreaterThan(0)

    const handles = collectLifecycleAdapters(suite)
    for (const h of handles) {
      expect(await Promise.resolve(h.adapter.hasAnyTenantData(TENANT_B))).toBe(false)
    }

    const mapB = await gov.listTenantMappings({ staffId: STAFF_ID, reason: '核验租户乙含已退出系统的删除结果' }, TENANT_B)
    expect(mapB).toHaveLength(9)
    expect(mapB.every((m) => m.status === 'DELETED')).toBe(true)
  })

  it('PostgreSQL 权限门禁：商户会话严禁读写 J5 治理表，平台会话严禁 DELETE 或篡改已成功编排凭证', async () => {
    const tenantCtx = { tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' as const }

    await expect(t.db.asTenant(tenantCtx, (tx) => tx.query('SELECT * FROM oss_component'))).rejects.toThrow()
    await expect(
      t.db.asTenant(tenantCtx, (tx) =>
        tx.query(
          `INSERT INTO oss_component (key, name, capability, kind, repo_url, license_spdx, license_class)
           VALUES ('test-rogue', 'Rogue', 'rogue', 'LIBRARY', 'https://github.com/example/rogue', 'MIT', 'PERMISSIVE')`,
        ),
      ),
    ).rejects.toThrow()

    await expect(t.db.asTenant(tenantCtx, (tx) => tx.query('SELECT * FROM provision_run'))).rejects.toThrow()
    await expect(
      t.db.asTenant(tenantCtx, (tx) =>
        tx.query(
          `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
           VALUES ($1, $2, 'PROVISION', 'logto', 'test-idem-rogue-001')`,
          [TENANT_A, 'a5000000-4444-4000-8000-000000000099'],
        ),
      ),
    ).rejects.toThrow()

    await expect(t.db.asTenant(tenantCtx, (tx) => tx.query('SELECT * FROM ext_tenant_map'))).rejects.toThrow()
    await expect(
      t.db.asTenant(tenantCtx, (tx) =>
        tx.query(
          `INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
           VALUES ($1, 'logto', 'ORGANIZATION', 'org-rogue', 'a5000000-4444-4000-8000-000000000099')`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow()

    const platformCtx = { staffId: STAFF_ID, reason: '核验编排凭证与外部映射防删除触发器及权限' }
    await expect(t.db.asPlatform(platformCtx, (tx) => tx.query('DELETE FROM provision_run'))).rejects.toThrow()
    await expect(t.db.asPlatform(platformCtx, (tx) => tx.query('DELETE FROM ext_tenant_map'))).rejects.toThrow()
    await expect(
      t.db.asPlatform(platformCtx, (tx) => tx.query(`UPDATE provision_run SET external_ref = 'tampered' WHERE status = 'SUCCEEDED'`)),
    ).rejects.toThrow()
  })

  it('loadDefaultSelfHostedSpecs 中 9 个镜像摘要均为互不相同的非规律高熵 sha256 格式（J5-05）', () => {
    const specs = loadDefaultSelfHostedSpecs()
    expect(specs).toHaveLength(9)

    const digests = specs.map((spec) => {
      const match = /^.+@sha256:([0-9a-f]{64})$/.exec(spec.imageWithDigest)
      expect(match, `${spec.key} 镜像摘要格式非法: ${spec.imageWithDigest}`).not.toBeNull()
      return match?.[1] ?? ''
    })

    // 9 个摘要互不相同且前 32 位前缀也互不相同（排除末尾递增假串）
    expect(new Set(digests).size).toBe(9)
    expect(new Set(digests.map((d) => d.slice(0, 32))).size).toBe(9)

    for (const hex of digests) {
      // 排除单字符大量重复（如 aaaaaaaa...）或规律模板 0123456789abcdef
      expect(hex).not.toMatch(/([0-9a-f])\1{7}/)
      expect(hex).not.toContain('0123456789abcdef')
      expect(hex).not.toContain('abcdef0123456789')
      expect(new Set(hex.split('')).size).toBeGreaterThanOrEqual(10)
    }
  })

  it('@platform/i18n 中 ossGovernance.* 治理后台文案在 zh-CN 与 en 双语齐全且非空', () => {
    const zhFlat = flattenMessages(MESSAGES['zh-CN'])
    const enFlat = flattenMessages(MESSAGES.en)

    const zhGovKeys = Object.keys(zhFlat)
      .filter((k) => k.startsWith('ossGovernance.'))
      .sort()
    const enGovKeys = Object.keys(enFlat)
      .filter((k) => k.startsWith('ossGovernance.'))
      .sort()

    expect(zhGovKeys.length).toBeGreaterThanOrEqual(18)
    expect(enGovKeys).toEqual(zhGovKeys)

    const requiredKeys = [
      'ossGovernance.title',
      'ossGovernance.catalogTab',
      'ossGovernance.provisioningTab',
      'ossGovernance.sbomExport',
      'ossGovernance.quarterlyReview',
      'ossGovernance.reviewDueNotice',
      'ossGovernance.statusAdopted',
      'ossGovernance.statusCandidate',
      'ossGovernance.statusRejected',
      'ossGovernance.statusRetired',
      'ossGovernance.licensePermissive',
      'ossGovernance.licenseConditional',
      'ossGovernance.licenseForbidden',
      'ossGovernance.actionProvision',
      'ossGovernance.actionSuspend',
      'ossGovernance.actionResume',
      'ossGovernance.actionDelete',
      'ossGovernance.actionReconcile',
    ]

    for (const key of requiredKeys) {
      expect(zhFlat[key]?.trim().length, `zh-CN 缺失或为空: ${key}`).toBeGreaterThan(0)
      expect(enFlat[key]?.trim().length, `en 缺失或为空: ${key}`).toBeGreaterThan(0)
    }
  })
})
