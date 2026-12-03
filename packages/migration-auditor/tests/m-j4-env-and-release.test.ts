// M-J4 验收测试（J2-03 测试先行）：四套环境治理、PGlite 进程内库功能开关、数据库三步变更与金丝雀回滚演练验收套件。
// 覆盖规格：docs/spec/modules/J4-环境与发布.md 全部完成定义与模块通用完成标准。

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { flattenMessages, MESSAGES } from '@platform/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnvAndReleaseGovernanceService, ENVIRONMENT_KEYS } from '../src/index.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

const TENANT_LIGHT = '44000000-0000-4000-8000-00000000000a'
const TENANT_APPL = '44000000-0000-4000-8000-00000000000b'
const USER_LIGHT = '44000000-1111-4000-8000-00000000000a'
const USER_APPL = '44000000-1111-4000-8000-00000000000b'
const STAFF_ID = '44000000-2222-4000-8000-000000000009'

describe('M-J4 四套环境治理、PGlite 进程内库功能开关、数据库三步变更与金丝雀回滚演练验收套件', () => {
  let t: TestDb
  let svc: ReturnType<typeof createEnvAndReleaseGovernanceService>

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'M-J4 环境与发布真库验收预置租户、成员与平台员工';
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_LIGHT}', 'j4-lighting-export', 'J4 Lighting Export Co Ltd', '环境治理验收灯具商户', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_APPL}', 'j4-appliance-export', 'J4 Appliance Export Co Ltd', '环境治理验收家电商户', 'SG', 'appliance', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${USER_LIGHT}', 'owner-lighting@j4-release.example', '灯具商户所有者', now()),
        ('${USER_APPL}', 'owner-appliance@j4-release.example', '家电商户所有者', now()),
        ('${STAFF_ID}', 'release-ops@platform-j4.example', '平台发布治理工程师', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_LIGHT}', '${USER_LIGHT}', 'OWNER'),
        ('${TENANT_APPL}', '${USER_APPL}', 'OWNER');
      INSERT INTO staff_account (user_id, role) VALUES
        ('${STAFF_ID}', 'OPERATIONS');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
    svc = createEnvAndReleaseGovernanceService({ db: t.db })
  }, 60_000)

  afterAll(async () => {
    await t.close()
  })

  // ---------- 1. 四套环境拓扑与预发/生产红线校验 ----------
  it('1. 四套环境拓扑齐全且预发真数据/生产沙盒违规启动被严格拦截并抛 AppError', () => {
    expect([...ENVIRONMENT_KEYS]).toEqual(['local', 'preview', 'staging', 'production'])

    const matrix = svc.loadEnvironmentMatrix()
    expect(matrix.environments).toHaveLength(4)
    expect(matrix.environments.map((env) => env.key)).toEqual(['local', 'preview', 'staging', 'production'])

    const byKey = new Map(matrix.environments.map((env) => [env.key, env]))
    const staging = byKey.get('staging')
    const production = byKey.get('production')
    expect(staging).toBeDefined()
    expect(staging?.parityWithProduction).toBe(true)
    expect(staging?.dataPolicy).toBe('SYNTHETIC_ONLY')
    expect(staging?.allowSandboxAdapters).toBe(false)

    expect(production).toBeDefined()
    expect(production?.allowSandboxAdapters).toBe(false)

    const prodSandboxBoot = svc.validateEnvironmentBoot({
      envKey: 'production',
      sandboxEnabled: true,
      usesRealPiiInStaging: false,
    })
    expect(prodSandboxBoot.allowed).toBe(false)
    expect(prodSandboxBoot.violations.length).toBeGreaterThanOrEqual(1)

    const stagingRealPiiBoot = svc.validateEnvironmentBoot({
      envKey: 'staging',
      sandboxEnabled: false,
      usesRealPiiInStaging: true,
    })
    expect(stagingRealPiiBoot.allowed).toBe(false)
    expect(stagingRealPiiBoot.violations.length).toBeGreaterThanOrEqual(1)

    const validStagingBoot = svc.validateEnvironmentBoot({
      envKey: 'staging',
      sandboxEnabled: false,
      usesRealPiiInStaging: false,
    })
    expect(validStagingBoot.allowed).toBe(true)
    expect(validStagingBoot.violations).toEqual([])

    expect(() =>
      svc.assertEnvironmentBootSafe({
        envKey: 'production',
        sandboxEnabled: true,
        usesRealPiiInStaging: false,
      }),
    ).toThrow(AppError)

    try {
      svc.assertEnvironmentBootSafe({
        envKey: 'staging',
        sandboxEnabled: false,
        usesRealPiiInStaging: true,
      })
      expect.unreachable('staging 使用真实个人数据时必须抛出 AppError')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
    }

    expect(() =>
      svc.assertEnvironmentBootSafe({
        envKey: 'production',
        sandboxEnabled: false,
        usesRealPiiInStaging: false,
      }),
    ).not.toThrow()
    expect(() =>
      svc.assertEnvironmentBootSafe({
        envKey: 'local',
        sandboxEnabled: true,
        usesRealPiiInStaging: false,
      }),
    ).not.toThrow()
  })

  // ---------- 2. 合并请求（PR）预览环境生命周期自动编排与回收 ----------
  it('2. 合并请求预览环境随 PR 自动派生隔离 schema 与预览子域，支持同 PR 幂等更新与关闭后销毁回收', () => {
    const first = svc.provisionPullRequestPreview({
      prNumber: 42,
      branchName: 'feat/j4-canary',
      commitSha: 'abcdef123456',
    })

    expect(first.prNumber).toBe(42)
    expect(first.previewId).toContain('42')
    expect(first.databaseSchema).toContain('42')
    expect(first.previewUrl).toMatch(/^https:\/\/.*42/)
    expect(first.commitSha).toBe('abcdef123456')
    expect(first.status).toBe('ACTIVE')

    const updated = svc.provisionPullRequestPreview({
      prNumber: 42,
      branchName: 'feat/j4-canary',
      commitSha: 'fedcba654321',
    })
    expect(updated.previewId).toBe(first.previewId)
    expect(updated.databaseSchema).toBe(first.databaseSchema)
    expect(updated.previewUrl).toBe(first.previewUrl)
    expect(updated.commitSha).toBe('fedcba654321')
    expect(updated.status).toBe('ACTIVE')

    const otherPr = svc.provisionPullRequestPreview({
      prNumber: 43,
      branchName: 'feat/j4-other',
      commitSha: '112233445566',
    })
    expect(otherPr.databaseSchema).not.toBe(first.databaseSchema)
    expect(otherPr.previewUrl).not.toBe(first.previewUrl)

    const destroyed = svc.teardownPullRequestPreview(42)
    expect(destroyed.prNumber).toBe(42)
    expect(destroyed.status).toBe('DESTROYED')
  })

  // ---------- 3. PGlite 进程内库功能开关：外部审批未到的功能默认关闭随主干安全上线 ----------
  it('3. 外部审批未到的功能开关默认 enabled=false 随主干上线，且总开关关闭时单租户强制开启仍严格返回 false', async () => {
    await svc.upsertFeatureFlag(
      {
        staffId: STAFF_ID,
        reason: '主干预埋未获外部审批的支付功能开关',
      },
      {
        key: 'payment.live_checkout',
        description: '真实收款通道上线开关',
        enabled: false,
        rolloutPercent: 100,
        industries: [],
      },
    )

    const enabledBeforeOverride = await svc.isFeatureEnabledForTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, 'payment.live_checkout')
    expect(enabledBeforeOverride).toBe(false)

    await svc.setTenantFeatureOverride(
      {
        staffId: STAFF_ID,
        reason: '测试总开关关闭时的单租户覆盖优先级',
      },
      {
        tenantId: TENANT_LIGHT,
        flagKey: 'payment.live_checkout',
        enabled: true,
        reason: '测试总开关关闭时的优先级',
      },
    )

    const enabledAfterOverride = await svc.isFeatureEnabledForTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, 'payment.live_checkout')
    expect(enabledAfterOverride).toBe(false)

    const unknownFlag = await svc.isFeatureEnabledForTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, 'nonexistent.unregistered_flag')
    expect(unknownFlag).toBe(false)
  })

  // ---------- 4. PGlite 进程内库功能开关：按行业包、灰度比例与单租户覆盖精准生效，且写审计日志与跨租户隔离 ----------
  it('4. PGlite 进程内库功能开关按行业包、灰度比例与单租户白名单精准生效，强制 RLS 跨租户隔离并落盘审计日志', async () => {
    await svc.upsertFeatureFlag(
      {
        staffId: STAFF_ID,
        reason: '按灯具行业包开放社媒自动发帖功能开关',
      },
      {
        key: 'social.auto_publish',
        description: '社媒渠道自动发帖功能开关',
        enabled: true,
        rolloutPercent: 100,
        industries: ['lighting'],
      },
    )

    expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, 'social.auto_publish')).toBe(true)
    expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_APPL, userId: USER_APPL, actor: 'MEMBER' }, 'social.auto_publish')).toBe(false)

    await svc.upsertFeatureFlag(
      {
        staffId: STAFF_ID,
        reason: '创建零比例灰度的智能客服草稿开关验证比例分桶',
      },
      {
        key: 'inbox.smart_draft_zero',
        description: '零比例灰度分桶测试开关',
        enabled: true,
        rolloutPercent: 0,
        industries: ['lighting'],
      },
    )
    expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, 'inbox.smart_draft_zero')).toBe(false)

    await svc.setTenantFeatureOverride(
      {
        staffId: STAFF_ID,
        reason: '为家电种子商户开通社媒自动发帖灰度白名单',
      },
      {
        tenantId: TENANT_APPL,
        flagKey: 'social.auto_publish',
        enabled: true,
        reason: '种子商户灰度内测放行',
      },
    )

    expect(await svc.isFeatureEnabledForTenant({ tenantId: TENANT_APPL, userId: USER_APPL, actor: 'MEMBER' }, 'social.auto_publish')).toBe(true)

    const lightVisibleOverrideTenants = await t.db.asTenant({ tenantId: TENANT_LIGHT, userId: USER_LIGHT, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ tenant_id: string; flag_key: string }>(`SELECT tenant_id, flag_key FROM feature_flag_tenant`)
      return res.rows.map((r) => r.tenant_id)
    })
    expect(lightVisibleOverrideTenants).not.toContain(TENANT_APPL)
    expect(lightVisibleOverrideTenants.every((id) => id === TENANT_LIGHT)).toBe(true)

    const flagAuditCount = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验功能开关变更与租户覆盖真库审计日志' }, async (tx) => {
      const res = await tx.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
             FROM audit_log
            WHERE target_type IN ('feature_flag', 'feature_flag_tenant')
               OR action LIKE '%feature_flag%'`,
      )
      return res.rows[0]?.cnt ?? 0
    })
    expect(flagAuditCount).toBeGreaterThanOrEqual(2)
  })

  // ---------- 5. 数据库变更三步法校验与一步破坏性 DDL 拦截 ----------
  it('5. 数据库变更三步法（EXPAND -> MIGRATE_DUAL_WRITE -> CONTRACT）合规放行且一步破坏性 DDL 或无回退计划被拦截', () => {
    const compliantPlan = svc.validateThreeStepDbChangePlan({
      changeId: 'chg-product-sku-v2',
      steps: [
        {
          phase: 'EXPAND',
          sql: 'ALTER TABLE product ADD COLUMN sku_code_v2 text',
          rollbackSql: 'ALTER TABLE product DROP COLUMN IF EXISTS sku_code_v2',
        },
        {
          phase: 'MIGRATE_DUAL_WRITE',
          sql: 'UPDATE product SET sku_code_v2 = sku WHERE sku_code_v2 IS NULL',
          rollbackSql: "UPDATE feature_flag SET enabled = false WHERE key = 'db.product_sku_v2_dual_write'",
          dualWriteFlagKey: 'db.product_sku_v2_dual_write',
        },
        {
          phase: 'CONTRACT',
          sql: 'ALTER TABLE product DROP COLUMN sku',
          rollbackSql: 'ALTER TABLE product ADD COLUMN sku text',
          backupVerified: true,
        },
      ],
    })
    expect(compliantPlan.valid).toBe(true)
    expect(compliantPlan.violations).toEqual([])

    const dropInExpandPlan = svc.validateThreeStepDbChangePlan({
      changeId: 'chg-bad-drop-in-expand',
      steps: [
        {
          phase: 'EXPAND',
          sql: 'ALTER TABLE product DROP COLUMN legacy_sku',
          rollbackSql: 'ALTER TABLE product ADD COLUMN legacy_sku text',
        },
        {
          phase: 'MIGRATE_DUAL_WRITE',
          sql: 'SELECT 1',
          rollbackSql: 'SELECT 1',
          dualWriteFlagKey: 'db.noop_dual_write',
        },
        {
          phase: 'CONTRACT',
          sql: 'SELECT 1',
          rollbackSql: 'SELECT 1',
          backupVerified: true,
        },
      ],
    })
    expect(dropInExpandPlan.valid).toBe(false)
    expect(dropInExpandPlan.violations.length).toBeGreaterThanOrEqual(1)

    const renameInExpandPlan = svc.validateThreeStepDbChangePlan({
      changeId: 'chg-bad-rename-in-expand',
      steps: [
        {
          phase: 'EXPAND',
          sql: 'ALTER TABLE product RENAME COLUMN legacy_sku TO modern_sku',
          rollbackSql: 'ALTER TABLE product RENAME COLUMN modern_sku TO legacy_sku',
        },
        {
          phase: 'MIGRATE_DUAL_WRITE',
          sql: 'SELECT 1',
          rollbackSql: 'SELECT 1',
          dualWriteFlagKey: 'db.rename_dual_write',
        },
        {
          phase: 'CONTRACT',
          sql: 'SELECT 1',
          rollbackSql: 'SELECT 1',
          backupVerified: true,
        },
      ],
    })
    expect(renameInExpandPlan.valid).toBe(false)
    expect(renameInExpandPlan.violations.length).toBeGreaterThanOrEqual(1)

    const missingRollbackPlan = svc.validateThreeStepDbChangePlan({
      changeId: 'chg-bad-missing-rollback',
      steps: [
        {
          phase: 'EXPAND',
          sql: 'ALTER TABLE product ADD COLUMN summary_v2 text',
          rollbackSql: '',
        },
        {
          phase: 'MIGRATE_DUAL_WRITE',
          sql: 'UPDATE product SET summary_v2 = summary',
          rollbackSql: "UPDATE feature_flag SET enabled = false WHERE key = 'db.summary_v2'",
          dualWriteFlagKey: 'db.summary_v2',
        },
        {
          phase: 'CONTRACT',
          sql: 'ALTER TABLE product DROP COLUMN summary',
          rollbackSql: 'ALTER TABLE product ADD COLUMN summary text',
          backupVerified: true,
        },
      ],
    })
    expect(missingRollbackPlan.valid).toBe(false)
    expect(missingRollbackPlan.violations.length).toBeGreaterThanOrEqual(1)
  })

  // ---------- 6. 生产金丝雀发布阶梯推进（5% -> 25% -> 100%）正常全量上线 ----------
  it('6. 生产金丝雀发布按 5% -> 25% -> 100% 阶梯推进，健康指标达标后全量 PROMOTED 上线', async () => {
    const staffCtx = {
      staffId: STAFF_ID,
      reason: '执行 J4 生产金丝雀正常阶梯放量发布',
    }

    const stage1 = await svc.startCanaryRelease(staffCtx, {
      releaseId: 'rel-2026-12-01-a',
      previousStableVersion: 'v1.4.0',
      candidateVersion: 'v1.5.0',
    })
    expect(stage1.releaseId).toBe('rel-2026-12-01-a')
    expect(stage1.trafficPercent).toBe(5)
    expect(stage1.status).toBe('CANARY_RUNNING')
    expect(stage1.activeVersion).toBe('v1.5.0')

    const stage2 = await svc.evaluateCanaryStep(staffCtx, 'rel-2026-12-01-a', {
      errorRateBps: 15,
      p95LatencyMs: 210,
    })
    expect(stage2.trafficPercent).toBe(25)
    expect(stage2.status).toBe('CANARY_RUNNING')

    const promoted = await svc.evaluateCanaryStep(staffCtx, 'rel-2026-12-01-a', {
      errorRateBps: 18,
      p95LatencyMs: 225,
    })
    expect(promoted.trafficPercent).toBe(100)
    expect(promoted.status).toBe('PROMOTED')
    expect(promoted.activeVersion).toBe('v1.5.0')
  })

  // ---------- 7. 生产金丝雀发布异常自动回滚演练并落盘 PGlite 进程内库 audit_log 凭证 ----------
  it('7. 生产金丝雀发布指标超阈值时自动触发回滚至上一稳定版本，并在 PGlite 进程内库 audit_log 写入演练回滚凭证', async () => {
    const staffCtx = {
      staffId: STAFF_ID,
      reason: '执行 J4 生产金丝雀故障注入自动回滚演练',
    }

    const started = await svc.startCanaryRelease(staffCtx, {
      releaseId: 'rel-drill-rollback-01',
      previousStableVersion: 'v1.5.0',
      candidateVersion: 'v1.6.0-bad',
      isDrill: true,
    })
    expect(started.trafficPercent).toBe(5)
    expect(started.isDrill).toBe(true)

    const rolledBack = await svc.evaluateCanaryStep(staffCtx, 'rel-drill-rollback-01', {
      errorRateBps: 260,
      p95LatencyMs: 680,
    })
    expect(rolledBack.status).toBe('ROLLED_BACK')
    expect(rolledBack.activeVersion).toBe('v1.5.0')
    expect(rolledBack.trafficPercent).toBe(0)

    const rollbackAuditRows = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验金丝雀自动回滚演练真库不可篡改审计凭证' }, async (tx) => {
      const res = await tx.query<{
        action: string
        actor_type: string
        actor_id: string | null
        metadata: Record<string, unknown> | null
      }>(
        `SELECT action, actor_type, actor_id, metadata
             FROM audit_log
            WHERE action = 'j4.release.canary_rolled_back'`,
      )
      return res.rows
    })

    expect(rollbackAuditRows.length).toBeGreaterThanOrEqual(1)
    expect(rollbackAuditRows[0]?.actor_id).toBe(STAFF_ID)
    const metaText = JSON.stringify(rollbackAuditRows[0]?.metadata ?? {})
    expect(metaText).toContain('rel-drill-rollback-01')
    expect(metaText).toContain('v1.5.0')
  })

  // ---------- 8. 监控指标、中英双语文案与 ENV-AND-RELEASE-GUIDE.md 核验 ----------
  it('8. 发布治理监控指标、中英双语 envAndRelease.* 文案（>=12 条）与工程手册齐全一致', () => {
    const metrics = svc.getReleaseGovernanceMetrics()
    expect(metrics.canaryRollbacks).toBeGreaterThanOrEqual(1)
    expect(metrics.previewEnvsCreated).toBeGreaterThanOrEqual(1)

    const zhFlat = flattenMessages(MESSAGES['zh-CN'])
    const enFlat = flattenMessages(MESSAGES.en)
    const zhKeys = Object.keys(zhFlat)
      .filter((k) => k.startsWith('envAndRelease.'))
      .sort()
    const enKeys = Object.keys(enFlat)
      .filter((k) => k.startsWith('envAndRelease.'))
      .sort()

    expect(zhKeys.length).toBeGreaterThanOrEqual(12)
    expect(zhKeys).toEqual(enKeys)
    for (const key of zhKeys) {
      expect(zhFlat[key]?.trim().length, `中文文案为空: ${key}`).toBeGreaterThan(0)
      expect(enFlat[key]?.trim().length, `英文文案为空: ${key}`).toBeGreaterThan(0)
    }

    const guidePath = resolve(REPO_ROOT, 'docs/engineering/ENV-AND-RELEASE-GUIDE.md')
    expect(existsSync(guidePath)).toBe(true)
    const guideContent = readFileSync(guidePath, 'utf8')
    for (const keyword of ['local', 'preview', 'staging', 'production', 'EXPAND']) {
      expect(guideContent).toContain(keyword)
    }
  })
})
