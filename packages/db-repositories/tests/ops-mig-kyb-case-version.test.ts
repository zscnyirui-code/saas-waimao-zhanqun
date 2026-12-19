// Wave 4 Track-4 P1 OPS-MIG-KYB-CASE-VERSION（DISPATCH-2026-12-15 §2-M4）独立 PostgreSQL / PGlite 验收测试：
// 1. 迁移 1016+ 为 kyb_case 新增 version int NOT NULL DEFAULT 1 CHECK (version >= 1) 及 BEFORE INSERT OR UPDATE 触发器 kyb_case_z_version_bump：
//    INSERT 强制置 version = 1，每次 UPDATE 强制置 version = OLD.version + 1（防篡改跳号），与既有 kyb_case_guard / touch_updated_at 共存；
// 2. 跨租户 RLS 隔离与最小权限入口守卫：商户 OWNER 只能读本租户 kyb_case，非 ops 入口调平台判定仓储抛 forbidden；
// 3. RBAC 权限矩阵：REVIEWER / SUPPORT / FINANCE_OPS 可读快照（getOpsKybCaseSnapshotInDb），写判定（decideKybCaseInDb）抛 forbidden；
//    staffRiskLevel = 'HIGH' 且 reviewMode = 'NONE'/缺省时抛 invalid_input；
// 4. 乐观锁并发冲突保护：expectedVersion 与库内当前 version 不一致时返回 { ok: false, code: 'version_conflict', expectedVersion, latestVersion, latestCase }，
//    零脏写 kyb_case、零多余 staff_action；匹配时原子推进 kyb_case（version + 1）并写入 EFFECTIVE staff_action（KYB_DECISION）；
// 5. 高危双人复核（SECOND_PERSON）：发起阶段写入 PENDING_REVIEW staff_action 且不提前改 kyb_case；同人自审被拒；
//    第二人 finalizeHighRiskKybDecisionInDb 同样校验乐观锁版本，版本一致时推进 kyb_case 与 staff_action 为 EFFECTIVE。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import {
  decideKybCase,
  decideKybCaseInDb,
  finalizeHighRiskKybDecisionInDb,
  getOpsKybCaseSnapshotInDb,
  KYB_CASE_DECISION_READ_ROLES,
  KYB_CASE_DECISION_WRITE_ROLES,
} from '../src/ops-kyb-case-version-repo.ts'

const uid = (n: number) => `10160000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid(1)
const TENANT_B = uid(2)
const TENANT_C = uid(3)

const OWNER_A = uid(11)
const OWNER_B = uid(12)

const STAFF_ADMIN_ID = uid(21)
const STAFF_OPS_ID = uid(22)
const STAFF_REVIEWER_ID = uid(23)
const STAFF_SUPPORT_ID = uid(24)

const CASE_A = uid(101)
const CASE_B = uid(102)
const CASE_C = uid(103)

const UBO_A = uid(201)
const UBO_B = uid(202)
const DOC_A = uid(301)
const DOC_B = uid(302)

describe('OPS-MIG-KYB-CASE-VERSION · kyb_case 乐观锁 version 迁移、触发器与双人复核冲突防护真库验收', () => {
  let fx: TestDb
  let opsDb: Db
  let adminDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    expect(files.some((f) => f.name.includes('kyb_case_version'))).toBe(true)
    fx = await createTestDb({ files })
    opsDb = createEntryDb(fx.appDriver, 'ops')
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true)")
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'kyb-ver-alpha', 'Kyb Alpha Export Sdn. Bhd.', '阿尔法验证外贸', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'kyb-ver-bravo', 'Kyb Bravo Trading Ltd.', '布拉沃验证贸易', 'SG', 'lighting', '1.0', 'ACTIVE'),
           ($3::uuid, 'kyb-ver-charlie', 'Kyb Charlie Co., Ltd.', '查理验证制造', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B, TENANT_C],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'owner.a@kyb-ver.example', 'Alpha Boss', now()),
           ($2::uuid, 'owner.b@kyb-ver.example', 'Bravo Boss', now()),
           ($3::uuid, 'staff.admin@platform-ops.example', '平台管理员甲', now()),
           ($4::uuid, 'staff.ops@platform-ops.example', '风险运营乙', now()),
           ($5::uuid, 'staff.reviewer@platform-ops.example', '独立复核丙', now()),
           ($6::uuid, 'staff.support@platform-ops.example', '客服支持丁', now())`,
        [OWNER_A, OWNER_B, STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_SUPPORT_ID],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'OPERATIONS'),
           ($3::uuid, 'REVIEWER'),
           ($4::uuid, 'SUPPORT')`,
        [STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_REVIEWER_ID, STAFF_SUPPORT_ID],
      )

      // CASE_A 与 CASE_B：先建 NOT_SUBMITTED（version=1），补齐登记证、UBO 与 CLEAR 制裁筛查，再提交进入 IN_REVIEW（version=2）
      for (const [caseId, tenantId, uboId, docId, regNo, legalName, idemPrefix] of [
        [CASE_A, TENANT_A, UBO_A, DOC_A, 'SSM-2026-ALPHA-01', 'Kyb Alpha Export Sdn. Bhd.', 'idem-kyb-ver-a'],
        [CASE_B, TENANT_B, UBO_B, DOC_B, 'UEN-2026-BRAVO-02', 'Kyb Bravo Trading Ltd.', 'idem-kyb-ver-b'],
      ] as const) {
        await tx.query(`INSERT INTO kyb_case (id, tenant_id, status) VALUES ($1::uuid, $2::uuid, 'NOT_SUBMITTED')`, [caseId, tenantId])
        await tx.query(
          `INSERT INTO beneficial_owner (id, tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tan Ah Kow', true, 100.00, 'MY', 'MY')`,
          [uboId, tenantId, caseId],
        )
        await tx.query(
          `INSERT INTO kyb_document (id, tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'REGISTRATION_CERT', $4, 'cert.pdf', 'application/pdf', 32768, repeat('a', 64))`,
          [docId, tenantId, caseId, `kyb/${tenantId}/cert.pdf`],
        )
        await tx.query(
          `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at)
           VALUES ($1::uuid, $2::uuid, 1, 'COMPANY', $3, 'SYNTH_SCREEN', '2026.1', $4, 'CLEAR', now())`,
          [tenantId, caseId, legalName, `${idemPrefix}-company-r1`],
        )
        await tx.query(
          `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name, provider, scope_version, idempotency_key, status, completed_at)
           VALUES ($1::uuid, $2::uuid, 1, 'PERSON', $3::uuid, 'Tan Ah Kow', 'SYNTH_SCREEN', '2026.1', $4, 'CLEAR', now())`,
          [tenantId, caseId, uboId, `${idemPrefix}-person-r1`],
        )
        await tx.query(
          `UPDATE kyb_case
              SET status = 'IN_REVIEW',
                  registration_country = 'MY',
                  registration_no = $3,
                  legal_name = $4,
                  legal_representative = 'Tan Ah Kow',
                  registered_address = '88 Jalan Ampang, Kuala Lumpur'
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, caseId, regNo, legalName],
        )
      }
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 迁移触发器 kyb_case_z_version_bump：INSERT 强制置 version=1（防伪造初值），每次 UPDATE 严格单调递增 OLD.version + 1，且跨租户 RLS 严格隔离', async () => {
    expect(KYB_CASE_DECISION_WRITE_ROLES).toEqual(['PLATFORM_ADMIN', 'OPERATIONS'])
    expect(KYB_CASE_DECISION_READ_ROLES).toEqual(['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'SUPPORT', 'FINANCE_OPS'])

    // 尝试在 INSERT 时伪造 version = 88，触发器必须强制归一为 1；随后 UPDATE 时伪造 version = 999，触发器必须强制置为 2
    const versions = await opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证 kyb_case_z_version_bump 触发器单调性' }, async (tx) => {
      const ins = await tx.query<{ version: number }>(
        `INSERT INTO kyb_case (id, tenant_id, status, version)
         VALUES ($1::uuid, $2::uuid, 'NOT_SUBMITTED', 88)
         RETURNING version`,
        [CASE_C, TENANT_C],
      )
      const upd = await tx.query<{ version: number }>(
        `UPDATE kyb_case SET operating_address = 'Penang Industrial Park', version = 999
          WHERE id = $1::uuid
          RETURNING version`,
        [CASE_C],
      )
      return { inserted: ins.rows[0]?.version, updated: upd.rows[0]?.version }
    })
    expect(versions).toEqual({ inserted: 1, updated: 2 })

    // 商户 OWNER_A 在 admin 入口只能看到 TENANT_A 的 kyb_case，看不到 TENANT_B / TENANT_C
    const ownerVisible = await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ id: string; version: number }>('SELECT id, version FROM kyb_case')
      return r.rows
    })
    expect(ownerVisible).toEqual([{ id: CASE_A, version: 2 }])

    // 非 ops 入口调用平台判定仓储必须失败关闭
    await expect(getOpsKybCaseSnapshotInDb(adminDb, { staffId: STAFF_ADMIN_ID, caseId: CASE_A })).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('2. 角色权限矩阵与参数门禁：REVIEWER / SUPPORT 可读快照但写判定被拒（forbidden）；HIGH 风险禁止 NONE 复核模式', async () => {
    const snap = await getOpsKybCaseSnapshotInDb(opsDb, {
      staffId: STAFF_REVIEWER_ID,
      caseId: CASE_A,
      reason: '独立复核员核对 KYB 案件快照',
    })
    expect(snap.id).toBe(CASE_A)
    expect(snap.tenantId).toBe(TENANT_A)
    expect(snap.status).toBe('IN_REVIEW')
    expect(snap.version).toBe(2)

    await expect(
      getOpsKybCaseSnapshotInDb(opsDb, {
        staffId: STAFF_SUPPORT_ID,
        caseId: uid(999),
      }),
    ).rejects.toMatchObject({ code: 'not_found' })

    for (const readOnlyStaffId of [STAFF_REVIEWER_ID, STAFF_SUPPORT_ID]) {
      await expect(
        decideKybCaseInDb(opsDb, {
          staffId: readOnlyStaffId,
          caseId: CASE_A,
          expectedVersion: 2,
          decision: 'NEEDS_INFO',
          reason: '只读角色尝试越权写企业验证判定',
          idempotencyKey: `idem-kyb-forbid-${readOnlyStaffId}`,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' })
    }

    await expect(
      decideKybCaseInDb(opsDb, {
        staffId: STAFF_OPS_ID,
        caseId: CASE_A,
        expectedVersion: 2,
        decision: 'REJECTED',
        reason: '高危判定遗漏复核模式校验测试',
        staffRiskLevel: 'HIGH',
        reviewMode: 'NONE',
        idempotencyKey: 'idem-kyb-high-no-review-0001',
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('3. 乐观锁冲突（version_conflict）与常规 EFFECTIVE 判定：过期版本零脏写，匹配版本原子推进 version+1 并落盘 staff_action', async () => {
    // 1) 传入过期版本号 1（当前真实版本为 2）：必须返回 version_conflict 且不改写 kyb_case、不新增 staff_action
    const staleBefore = await decideKybCaseInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      caseId: CASE_A,
      expectedVersion: 1,
      decision: 'NEEDS_INFO',
      reason: '旧版本窗口提交补件要求应当被乐观锁拦截',
      idempotencyKey: 'idem-kyb-stale-before-0001',
    })
    expect(staleBefore.ok).toBe(false)
    if (!staleBefore.ok) {
      expect(staleBefore.code).toBe('version_conflict')
      expect(staleBefore.expectedVersion).toBe(1)
      expect(staleBefore.latestVersion).toBe(2)
      expect(staleBefore.latestCase.status).toBe('IN_REVIEW')
    }

    const actionCountBefore = await opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '核对冲突未产生多余员工操作记录' }, async (tx) => {
      const r = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM staff_action WHERE tenant_id = $1::uuid AND action_type = 'KYB_DECISION'`, [
        TENANT_A,
      ])
      return r.rows[0]?.cnt ?? 0
    })
    expect(actionCountBefore).toBe(0)

    // 2) 传入正确版本号 2：批准通过，version 升为 3，同步落盘 EFFECTIVE 的 KYB_DECISION staff_action
    const approved = await decideKybCaseInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      caseId: CASE_A,
      expectedVersion: 2,
      decision: 'APPROVED',
      reason: '企业注册证与受益人制裁筛查全部核验无误，准予通过',
      riskLevel: 'LOW',
      riskScore: 12.5,
      ruleVersion: 'kyb-r1-2026',
      idempotencyKey: 'idem-kyb-approve-case-a-0002',
    })
    expect(approved.ok).toBe(true)
    if (approved.ok) {
      expect(approved.status).toBe('EFFECTIVE')
      expect(approved.previousVersion).toBe(2)
      expect(approved.committedVersion).toBe(3)
      expect(approved.kybCase.status).toBe('APPROVED')
      expect(approved.kybCase.version).toBe(3)
      expect(approved.kybCase.approvedAtIso).not.toBeNull()
    }

    // 3) 另一位运营仍持旧版本 2 并发提交 REJECTED：必须返回 version_conflict（latestVersion = 3），绝不覆盖已批准结果
    const concurrentStale = await decideKybCase(opsDb, {
      staffId: STAFF_ADMIN_ID,
      caseId: CASE_A,
      expectedVersion: 2,
      decision: 'REJECTED',
      reason: '并发旧窗口尝试驳回但版本已落后',
      idempotencyKey: 'idem-kyb-concurrent-stale-0003',
    })
    expect(concurrentStale.ok).toBe(false)
    if (!concurrentStale.ok) {
      expect(concurrentStale.code).toBe('version_conflict')
      expect(concurrentStale.expectedVersion).toBe(2)
      expect(concurrentStale.latestVersion).toBe(3)
      expect(concurrentStale.latestCase.status).toBe('APPROVED')
    }
  })

  it('4. 高危 SECOND_PERSON 双人复核：发起只记 PENDING_REVIEW 不提前改案件，拦截自审与复核前版本漂移，第二人复核通过后原子生效', async () => {
    const initiated = await decideKybCaseInDb(opsDb, {
      staffId: STAFF_OPS_ID,
      caseId: CASE_B,
      expectedVersion: 2,
      decision: 'REJECTED',
      reason: '高风险跨境贸易主体异常，提请双人复核驳回企业验证',
      staffRiskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      riskLevel: 'HIGH',
      riskScore: 88,
      idempotencyKey: 'idem-kyb-high-second-person-b1',
    })
    expect(initiated.ok).toBe(true)
    if (!initiated.ok) return

    expect(initiated.status).toBe('PENDING_REVIEW')
    expect(initiated.previousVersion).toBe(2)
    expect(initiated.committedVersion).toBe(2)
    expect(initiated.kybCase.status).toBe('IN_REVIEW')
    expect(initiated.kybCase.version).toBe(2)

    // 发起人自己充当第二人复核必须被拒绝
    await expect(
      finalizeHighRiskKybDecisionInDb(opsDb, {
        reviewerStaffId: STAFF_OPS_ID,
        staffActionId: initiated.staffActionId,
        expectedVersion: 2,
        reviewNote: '发起人尝试自审高危 KYB 判定',
      }),
    ).rejects.toThrow()

    // 若第二人复核传入过期的 expectedVersion（如 1），返回 version_conflict 且案件仍保持 IN_REVIEW
    const staleFinalize = await finalizeHighRiskKybDecisionInDb(opsDb, {
      reviewerStaffId: STAFF_ADMIN_ID,
      staffActionId: initiated.staffActionId,
      expectedVersion: 1,
      reviewNote: '持旧版本号复核应当被乐观锁拦截',
    })
    expect(staleFinalize.ok).toBe(false)
    if (!staleFinalize.ok) {
      expect(staleFinalize.code).toBe('version_conflict')
      expect(staleFinalize.latestVersion).toBe(2)
    }

    // 独立第二人（STAFF_ADMIN_ID）持最新 expectedVersion=2 复核通过：案件推进为 REJECTED、version 升为 3，staff_action 升为 EFFECTIVE
    const finalized = await finalizeHighRiskKybDecisionInDb(opsDb, {
      reviewerStaffId: STAFF_ADMIN_ID,
      staffActionId: initiated.staffActionId,
      expectedVersion: 2,
      reviewNote: '独立复核确认主体登记文件存在重大不一致，同意驳回',
    })
    expect(finalized.ok).toBe(true)
    if (finalized.ok) {
      expect(finalized.status).toBe('EFFECTIVE')
      expect(finalized.previousVersion).toBe(2)
      expect(finalized.committedVersion).toBe(3)
      expect(finalized.kybCase.status).toBe('REJECTED')
      expect(finalized.kybCase.version).toBe(3)
    }
  })
})
