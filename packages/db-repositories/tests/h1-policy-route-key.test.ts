// H1-13 (H1-POLICY-ROUTE-KEY):
// 验证全迁移库（0200 四列唯一键 task_key × data_level × requires_cn_consent × requires_eligibility）与
// 旧 0001-0006 基线库下平台公开文案路由策略的新增、同键更新不换号、跨事务重读、审计一致性与其他路由/触发器约束。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

describe('H1-POLICY-ROUTE-KEY 平台公开文案策略在全迁移库与旧基线的登记与同键更新', () => {
  let fullDb: TestDb
  let legacyDb: TestDb
  const staffId = randomUUID()

  beforeAll(async () => {
    fullDb = await createTestDb({ files: loadMigrations() })
    legacyDb = await createTestDb({ files: loadMigrations(undefined, { range: '0001-0006' }), cache: false })

    await fullDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'ops-h1-route@example.test','Ops Admin')", [staffId])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staffId])
    })
  }, 120_000)

  afterAll(async () => {
    await fullDb?.close()
    await legacyDb?.close()
  }, 30_000)

  it('全迁移库按四列唯一键新增并同键更新 PUBLIC 文案策略不换号，跨事务重读值与审计一致，且保留同任务其他条件路由与安全约束', async () => {
    const opsRepo = createExtendedPgRepositories(createEntryDb(fullDb.appDriver, 'ops'))

    const epPrimaryV1 = await opsRepo.registerModelEndpointByPlatform({
      staffId,
      reason: '登记公开文案主自托管端点 v1',
      key: 'self-qwen-copy-v1',
      provider: 'self_vllm',
      model: 'qwen2.5-14b-instruct',
      baseUrl: 'https://vllm-sg-1.internal.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'SG',
      allowsPersonalData: false,
    })
    const epPrimaryV2 = await opsRepo.registerModelEndpointByPlatform({
      staffId,
      reason: '登记公开文案升级自托管端点 v2',
      key: 'self-qwen-copy-v2',
      provider: 'self_vllm',
      model: 'qwen2.5-32b-instruct',
      baseUrl: 'https://vllm-sg-2.internal.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'SG',
      allowsPersonalData: false,
    })
    const epCnHosted = await opsRepo.registerModelEndpointByPlatform({
      staffId,
      reason: '登记境内自托管端点供有同意书路由使用',
      key: 'self-deepseek-cn-v1',
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: 'https://vllm-cn-1.internal.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'CN',
      allowsPersonalData: false,
    })

    // 1. 新增 PUBLIC 公开文案路由（默认 requires_cn_consent=false, requires_eligibility=false）
    const createdPublic = await opsRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '首次登记站点公开文案生成策略',
      taskKey: 'site.public_copy',
      dataLevel: 'PUBLIC',
      primaryEndpointId: epPrimaryV1.endpointId,
      maxOutputTokens: 2048,
      timeoutMs: 25_000,
    })
    expect(createdPublic.policyId).toMatch(/^[0-9a-f-]{36}$/i)

    // 2. 新增同任务其他路由（INTERNAL 底线路由 + INTERNAL 需境内同意书路由），互不覆盖
    const internalBase = await opsRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '登记同任务 INTERNAL 默认非境内路由',
      taskKey: 'site.public_copy',
      dataLevel: 'INTERNAL',
      primaryEndpointId: epPrimaryV1.endpointId,
      maxOutputTokens: 1536,
      timeoutMs: 20_000,
    })
    const internalCnConsent = await opsRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '登记同任务 INTERNAL 需境内处理同意书路由',
      taskKey: 'site.public_copy',
      dataLevel: 'INTERNAL',
      requiresCnConsent: true,
      requiresEligibility: false,
      primaryEndpointId: epCnHosted.endpointId,
      fallbackEndpointId: epPrimaryV1.endpointId,
      maxOutputTokens: 1536,
      timeoutMs: 20_000,
    })
    expect(new Set([createdPublic.policyId, internalBase.policyId, internalCnConsent.policyId]).size).toBe(3)

    // 3. 同四列键更新 PUBLIC 公开文案策略：保持同一 policyId 不换号，更新主端点、备用端点与限额
    const updatedPublic = await opsRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '升级站点公开文案主端点与输出上限',
      taskKey: 'site.public_copy',
      dataLevel: 'PUBLIC',
      primaryEndpointId: epPrimaryV2.endpointId,
      fallbackEndpointId: epPrimaryV1.endpointId,
      maxOutputTokens: 4096,
      timeoutMs: 35_000,
    })
    expect(updatedPublic.policyId).toBe(createdPublic.policyId)

    // 4. 独立新事务重读 model_policy 与 audit_log
    const persisted = await fullDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const policies = await tx.query<{
        id: string
        task_key: string
        data_level: string
        requires_cn_consent: boolean
        requires_eligibility: boolean
        primary_endpoint_id: string
        fallback_endpoint_id: string | null
        max_output_tokens: number
        timeout_ms: number
        enabled: boolean
      }>(
        `SELECT id, task_key, data_level, requires_cn_consent, requires_eligibility,
                primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms, enabled
           FROM model_policy
          WHERE task_key = 'site.public_copy'
          ORDER BY data_level, requires_cn_consent, requires_eligibility`,
      )
      const audits = await tx.query<{
        actor_type: string
        actor_id: string | null
        action: string
        target_type: string
        target_id: string | null
        metadata: Record<string, unknown>
      }>(
        `SELECT actor_type, actor_id, action, target_type, target_id, metadata
           FROM audit_log
          WHERE action = 'model_policy.register'
          ORDER BY created_at ASC, id ASC`,
      )
      return { policies: policies.rows, audits: audits.rows }
    })

    expect(persisted.policies).toEqual([
      {
        id: internalBase.policyId,
        task_key: 'site.public_copy',
        data_level: 'INTERNAL',
        requires_cn_consent: false,
        requires_eligibility: false,
        primary_endpoint_id: epPrimaryV1.endpointId,
        fallback_endpoint_id: null,
        max_output_tokens: 1536,
        timeout_ms: 20_000,
        enabled: true,
      },
      {
        id: internalCnConsent.policyId,
        task_key: 'site.public_copy',
        data_level: 'INTERNAL',
        requires_cn_consent: true,
        requires_eligibility: false,
        primary_endpoint_id: epCnHosted.endpointId,
        fallback_endpoint_id: epPrimaryV1.endpointId,
        max_output_tokens: 1536,
        timeout_ms: 20_000,
        enabled: true,
      },
      {
        id: createdPublic.policyId,
        task_key: 'site.public_copy',
        data_level: 'PUBLIC',
        requires_cn_consent: false,
        requires_eligibility: false,
        primary_endpoint_id: epPrimaryV2.endpointId,
        fallback_endpoint_id: epPrimaryV1.endpointId,
        max_output_tokens: 4096,
        timeout_ms: 35_000,
        enabled: true,
      },
    ])

    const publicAudits = persisted.audits.filter((a) => a.target_id === createdPublic.policyId)
    expect(publicAudits).toHaveLength(2)
    expect(publicAudits[0]).toMatchObject({
      actor_type: 'STAFF',
      actor_id: staffId,
      action: 'model_policy.register',
      target_type: 'MODEL_POLICY',
      target_id: createdPublic.policyId,
      metadata: {
        taskKey: 'site.public_copy',
        dataLevel: 'PUBLIC',
        primaryEndpointId: epPrimaryV1.endpointId,
        reason: '首次登记站点公开文案生成策略',
      },
    })
    expect(publicAudits[1]).toMatchObject({
      actor_type: 'STAFF',
      actor_id: staffId,
      action: 'model_policy.register',
      target_type: 'MODEL_POLICY',
      target_id: createdPublic.policyId,
      metadata: {
        taskKey: 'site.public_copy',
        dataLevel: 'PUBLIC',
        primaryEndpointId: epPrimaryV2.endpointId,
        reason: '升级站点公开文案主端点与输出上限',
      },
    })

    // 5. 全部数据库约束仍严格生效：非公开数据无同意书指向境内端点（MG002）、PERSONAL 指向非个人数据端点均被拒绝且不落脏审计
    const auditCountBeforeRejects = persisted.audits.length
    await expect(
      opsRepo.registerModelPolicyByPlatform({
        staffId,
        reason: '验证无同意书 INTERNAL 指向境内端点被触发器拦截',
        taskKey: 'site.illegal_cn_route',
        dataLevel: 'INTERNAL',
        requiresCnConsent: false,
        primaryEndpointId: epCnHosted.endpointId,
        maxOutputTokens: 1024,
        timeoutMs: 15_000,
      }),
    ).rejects.toThrow()

    await expect(
      opsRepo.registerModelPolicyByPlatform({
        staffId,
        reason: '验证 PERSONAL 指向非 PII 端点被触发器拦截',
        taskKey: 'site.illegal_pii_route',
        dataLevel: 'PERSONAL',
        primaryEndpointId: epPrimaryV1.endpointId,
        maxOutputTokens: 1024,
        timeoutMs: 15_000,
      }),
    ).rejects.toThrow(/allows_personal_data/i)

    const auditCountAfterRejects = await fullDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ cnt: number }>("SELECT count(*)::int AS cnt FROM audit_log WHERE action = 'model_policy.register'")
      return res.rows[0]?.cnt ?? -1
    })
    expect(auditCountAfterRejects).toBe(auditCountBeforeRejects)
  })

  it('兼容旧 0001-0006 基线库两列唯一键的新增与同键更新不换号', async () => {
    const legacyRepo = createExtendedPgRepositories(legacyDb.db)

    const ep1 = await legacyRepo.registerModelEndpointByPlatform({
      staffId,
      reason: '旧基线登记公开端点 1',
      key: 'legacy-self-copy-1',
      provider: 'self_vllm',
      model: 'qwen2.5-7b',
      baseUrl: 'https://legacy-vllm-1.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'SG',
      allowsPersonalData: false,
    })
    const ep2 = await legacyRepo.registerModelEndpointByPlatform({
      staffId,
      reason: '旧基线登记公开端点 2',
      key: 'legacy-self-copy-2',
      provider: 'self_vllm',
      model: 'qwen2.5-14b',
      baseUrl: 'https://legacy-vllm-2.example/v1',
      hosting: 'SELF_HOSTED',
      dataRegion: 'SG',
      allowsPersonalData: false,
    })

    const first = await legacyRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '旧基线首次登记公开文案策略',
      taskKey: 'legacy.public_copy',
      dataLevel: 'PUBLIC',
      primaryEndpointId: ep1.endpointId,
      maxOutputTokens: 1024,
      timeoutMs: 15_000,
    })
    const second = await legacyRepo.registerModelPolicyByPlatform({
      staffId,
      reason: '旧基线更新同键公开文案策略',
      taskKey: 'legacy.public_copy',
      dataLevel: 'PUBLIC',
      primaryEndpointId: ep2.endpointId,
      maxOutputTokens: 2048,
      timeoutMs: 25_000,
    })
    expect(second.policyId).toBe(first.policyId)

    const legacyCheck = await legacyDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = await tx.query<{ id: string; primary_endpoint_id: string; max_output_tokens: number; timeout_ms: number }>(
        "SELECT id, primary_endpoint_id, max_output_tokens, timeout_ms FROM model_policy WHERE task_key = 'legacy.public_copy'",
      )
      const audits = await tx.query<{ target_id: string }>("SELECT target_id FROM audit_log WHERE action = 'model_policy.register' AND target_id = $1", [
        first.policyId,
      ])
      return { rows: rows.rows, auditCount: audits.rows.length }
    })

    expect(legacyCheck.rows).toEqual([
      {
        id: first.policyId,
        primary_endpoint_id: ep2.endpointId,
        max_output_tokens: 2048,
        timeout_ms: 25_000,
      },
    ])
    expect(legacyCheck.auditCount).toBe(2)
  })
})
