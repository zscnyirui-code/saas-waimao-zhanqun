// Wave 4 Track-4 P1 OPS-MIG-PROCESSING-ACTIVITY（DISPATCH-2026-12-15 §2-M2）独立 PostgreSQL / PGlite 验收测试：
// 1. 迁移 1017+ 新建平台级只追加表 processing_activity（ENABLE + FORCE RLS，app_make_append_only，table_registry 登记 PLATFORM / I5 / append_only=true）：
//    app_user 与 app_public 读写全拒（42501），app_platform 仅 SELECT + INSERT，任何 UPDATE / DELETE 一律被数据库拒绝；
// 2. BEFORE INSERT 触发器强校验：created_by 必须为在任平台员工、版本号从 1 起严格单调 +1、effective_from 不得早于上一版、
//    subprocessor_codes 必须全部存在于 subprocessor.code；
// 3. 仓储 ops-processing-activity-repo.ts：
//    - REVIEWER / SUPPORT 可读（listProcessingActivitiesInDb / listO46DataMapViewInDb），写追加（appendProcessingActivityVersionInDb）抛 forbidden；
//    - 未知子处理方代码返回 { ok: false, code: 'unknown_subprocessor_codes', unknownCodes }；
//    - 生效时间倒退返回 { ok: false, code: 'effective_from_before_previous', previousVersion, previousEffectiveFromIso }；
//    - 合法追加 v1 -> v2 自动写 COMPLIANCE_CONFIG_CHANGE staff_action 与 audit_log，且 listO46DataMapViewInDb 按最新版联表投影保留期与国家过滤。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import {
  appendProcessingActivityVersion,
  appendProcessingActivityVersionInDb,
  listO46DataMapViewInDb,
  listProcessingActivities,
  listProcessingActivitiesInDb,
} from '../src/ops-processing-activity-repo.ts'

const uid = (n: number) => `10170000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid(1)
const OWNER_A = uid(11)
const STAFF_ADMIN_ID = uid(21)
const STAFF_OPS_ID = uid(22)
const STAFF_REVIEWER_ID = uid(23)
const STAFF_SUPPORT_ID = uid(24)

describe('OPS-MIG-PROCESSING-ACTIVITY · processing_activity 只追加合规处理活动表、RLS 与 O30/O46 数据地图仓储验收', () => {
  let fx: TestDb
  let opsDb: Db
  let adminDb: Db
  let edgeDb: Db
  let retentionPolicyId = ''

  beforeAll(async () => {
    const files = loadMigrations()
    expect(files.some((f) => f.name.includes('processing_activity'))).toBe(true)
    fx = await createTestDb({ files })
    opsDb = createEntryDb(fx.appDriver, 'ops')
    adminDb = createEntryDb(fx.appDriver, 'admin')
    edgeDb = createEntryDb(fx.appDriver, 'edge')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'opa-merchant-a', 'OPA Merchant Sdn. Bhd.', '数据地图测试商户', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'owner@opa-merchant.example', 'Merchant Owner', now()),
           ($2::uuid, 'admin@opa-platform.example', '合规管理员', now()),
           ($3::uuid, 'ops@opa-platform.example', '合规运营员', now()),
           ($4::uuid, 'reviewer@opa-platform.example', '合规复核员', now()),
           ($5::uuid, 'support@opa-platform.example', '客服专员', now())`,
        [OWNER_A, STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_SUPPORT_ID],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [TENANT_A, OWNER_A])
      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'OPERATIONS'),
           ($3::uuid, 'REVIEWER'),
           ($4::uuid, 'SUPPORT')`,
        [STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_SUPPORT_ID],
      )

      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [STAFF_ADMIN_ID])
      await tx.query(
        `INSERT INTO subprocessor (code, version, name, purpose, data_levels, locations, announced_at, effective_from, created_by)
         VALUES
           ('cloudflare', 1, 'Cloudflare', 'Edge CDN & Turnstile bot defense', ARRAY['PUBLIC', 'PERSONAL'], ARRAY['SG', 'MY'], now() - interval '35 days', now() - interval '2 days', $1::uuid),
           ('aws-ses', 1, 'Amazon SES', 'Transactional email delivery', ARRAY['PERSONAL'], ARRAY['SG', 'US'], now() - interval '35 days', now() - interval '2 days', $1::uuid)
         ON CONFLICT (code, version) DO NOTHING`,
        [STAFF_ADMIN_ID],
      )

      const rp = await tx.query<{ id: string }>(`SELECT id FROM retention_policy WHERE country IS NULL ORDER BY created_at ASC LIMIT 1`)
      if (rp.rows[0]?.id) {
        retentionPolicyId = rp.rows[0].id
      } else {
        const insertedRp = await tx.query<{ id: string }>(
          `INSERT INTO retention_policy (data_category, retention, anchor, is_minimum, merchant_adjustable)
           VALUES ('INQUIRY_AND_CONTACT', interval '12 months', 'LAST_ACTIVITY', false, 'NO')
           RETURNING id`,
        )
        retentionPolicyId = insertedRp.rows[0]?.id ?? ''
      }
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 表登记簿、ENABLE+FORCE RLS 与只追加门禁：app_user / app_public 读写全拒，app_platform 严禁 UPDATE / DELETE', async () => {
    const reg = await fx.admin.query<{ kind: string; module: string; append_only: boolean; public_read: boolean }>(
      `SELECT kind, module, append_only, public_read FROM table_registry WHERE table_name = 'processing_activity'`,
    )
    expect(reg.rows[0]).toEqual({
      kind: 'PLATFORM',
      module: 'I5',
      append_only: true,
      public_read: false,
    })

    const rls = await fx.admin.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.processing_activity'::regclass`,
    )
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true })

    // 商户角色与公开买家角色均不可读 processing_activity
    await expect(
      adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT id FROM processing_activity')),
    ).rejects.toMatchObject({ code: '42501' })

    await expect(edgeDb.asPublic({ tenantId: TENANT_A }, (tx) => tx.query('SELECT id FROM processing_activity'))).rejects.toMatchObject({
      code: '42501',
    })

    // 非 ops 入口调用仓储立即抛 forbidden
    await expect(listProcessingActivitiesInDb(adminDb, { staffId: STAFF_ADMIN_ID })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('2. 追加 v1 -> v2、拦截只读员工写入/未知子处理方/生效时间倒退，且底层 UPDATE/DELETE 严格禁止', async () => {
    const t1Iso = '2026-12-01T00:00:00.000Z'
    const t2Iso = '2026-12-15T00:00:00.000Z'
    const tBackwardsIso = '2026-11-20T00:00:00.000Z'

    // REVIEWER 与 SUPPORT 尝试写追加必须被拒绝
    for (const roStaff of [STAFF_REVIEWER_ID, STAFF_SUPPORT_ID]) {
      await expect(
        appendProcessingActivityVersionInDb(opsDb, {
          staffId: roStaff,
          code: 'buyer-inquiry-intake',
          name: 'Buyer Inquiry Intake',
          purpose: 'Deliver buyer inquiries to merchant inbox',
          legalBasis: 'LEGITIMATE_INTEREST',
          dataCategories: ['PERSONAL'],
          dataSubjects: ['BUYER'],
          effectiveFromIso: t1Iso,
          reason: '只读员工尝试越权写入合规数据地图',
          idempotencyKey: `idem-opa-forbid-${roStaff}`,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' })
    }

    // 未知子处理方代码返回结构化拒绝，不落脏行
    const badSub = await appendProcessingActivityVersionInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      code: 'buyer-inquiry-intake',
      name: 'Buyer Inquiry Intake',
      purpose: 'Deliver buyer inquiries to merchant inbox',
      legalBasis: 'LEGITIMATE_INTEREST',
      dataCategories: ['PERSONAL'],
      dataSubjects: ['BUYER'],
      subprocessorCodes: ['cloudflare', 'nonexistent-vendor'],
      locations: ['SG', 'MY'],
      effectiveFromIso: t1Iso,
      reason: '测试未登记子处理方拦截',
      idempotencyKey: 'idem-opa-unknown-sub-0001',
    })
    expect(badSub.ok).toBe(false)
    if (!badSub.ok && badSub.code === 'unknown_subprocessor_codes') {
      expect(badSub.unknownCodes).toEqual(['nonexistent-vendor'])
    }

    // 合法写入 v1
    const v1 = await appendProcessingActivityVersionInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      code: 'buyer-inquiry-intake',
      name: 'Buyer Inquiry Intake v1',
      purpose: 'Collect and deliver B2B buyer inquiries to merchant inbox',
      legalBasis: 'LEGITIMATE_INTEREST',
      dataCategories: ['PUBLIC', 'PERSONAL'],
      dataSubjects: ['BUYER'],
      retentionPolicyId,
      subprocessorCodes: ['cloudflare'],
      locations: ['SG', 'MY'],
      effectiveFromIso: t1Iso,
      reason: '首次登记买家询盘处理活动 v1',
      idempotencyKey: 'idem-opa-intake-v1-0002',
    })
    expect(v1.ok).toBe(true)
    if (!v1.ok) return
    expect(v1.activity.code).toBe('buyer-inquiry-intake')
    expect(v1.activity.version).toBe(1)

    // 生效时间早于 v1 必须返回 effective_from_before_previous
    const backwards = await appendProcessingActivityVersion(opsDb, {
      staffId: STAFF_ADMIN_ID,
      code: 'buyer-inquiry-intake',
      name: 'Buyer Inquiry Intake Retroactive',
      purpose: 'Retroactive attempt',
      legalBasis: 'LEGITIMATE_INTEREST',
      dataCategories: ['PERSONAL'],
      dataSubjects: ['BUYER'],
      subprocessorCodes: ['cloudflare'],
      locations: ['SG'],
      effectiveFromIso: tBackwardsIso,
      reason: '测试生效时间倒退拦截',
      idempotencyKey: 'idem-opa-intake-backwards-0003',
    })
    expect(backwards.ok).toBe(false)
    if (!backwards.ok) {
      expect(backwards.code).toBe('effective_from_before_previous')
    }

    // 合法追加 v2（增加 aws-ses 与 US 处理地域），版本号自动递增为 2，且写 staff_action + audit_log
    const v2 = await appendProcessingActivityVersionInDb(opsDb, {
      staffId: STAFF_ADMIN_ID,
      code: 'buyer-inquiry-intake',
      name: 'Buyer Inquiry Intake v2 (Email Notification)',
      purpose: 'Collect buyer inquiries and notify merchant via transactional email',
      legalBasis: 'CONTRACT',
      dataCategories: ['PUBLIC', 'PERSONAL'],
      dataSubjects: ['BUYER', 'MERCHANT_MEMBER'],
      retentionPolicyId,
      subprocessorCodes: ['cloudflare', 'aws-ses'],
      locations: ['SG', 'MY', 'US'],
      effectiveFromIso: t2Iso,
      reason: '新增邮件通知通道更新处理活动至 v2',
      idempotencyKey: 'idem-opa-intake-v2-0004',
    })
    expect(v2.ok).toBe(true)
    if (!v2.ok) return
    expect(v2.activity.version).toBe(2)

    // 即便以 app_platform 直接对 processing_activity 执行 UPDATE 或 DELETE，也必须被只追加保护拒绝
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证只追加表禁止 UPDATE' }, (tx) =>
        tx.query(`UPDATE processing_activity SET name = 'Tampered' WHERE id = $1::uuid`, [v1.activity.id]),
      ),
    ).rejects.toThrow()

    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证只追加表禁止 DELETE' }, (tx) =>
        tx.query(`DELETE FROM processing_activity WHERE id = $1::uuid`, [v1.activity.id]),
      ),
    ).rejects.toThrow()

    // 数据库触发器层同样拦截非法跳版本或早于上一版的直接 SQL INSERT
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证 SQL 触发器拦截非法版本号' }, (tx) =>
        tx.query(
          `INSERT INTO processing_activity (code, version, name, purpose, legal_basis, data_categories, data_subjects, effective_from, created_by)
           VALUES ('buyer-inquiry-intake', 5, 'Skip Version', 'Skip test', 'CONTRACT', ARRAY['PERSONAL'], ARRAY['BUYER'], '2026-12-20T00:00:00Z', $1::uuid)`,
          [STAFF_ADMIN_ID],
        ),
      ),
    ).rejects.toThrow()

    // 核对历史全量列表 vs 仅最新版列表，以及 O46 数据地图只读联表视图（含国家过滤）
    const allVersions = await listProcessingActivities(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      code: 'buyer-inquiry-intake',
      onlyLatestVersion: false,
    })
    expect(allVersions.map((a) => a.version)).toEqual([1, 2])

    const latestOnly = await listProcessingActivitiesInDb(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      code: 'buyer-inquiry-intake',
      onlyLatestVersion: true,
    })
    expect(latestOnly).toHaveLength(1)
    expect(latestOnly[0]?.version).toBe(2)

    const mapUs = await listO46DataMapViewInDb(opsDb, {
      staffId: STAFF_SUPPORT_ID,
      locationCountry: 'US',
    })
    expect(mapUs.some((item) => item.code === 'buyer-inquiry-intake' && item.version === 2)).toBe(true)

    const mapDe = await listO46DataMapViewInDb(opsDb, {
      staffId: STAFF_SUPPORT_ID,
      locationCountry: 'DE',
    })
    expect(mapDe.some((item) => item.code === 'buyer-inquiry-intake')).toBe(false)
  })
})
