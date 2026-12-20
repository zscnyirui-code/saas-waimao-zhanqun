// OPS-KYB-PROCESSING-API-WIRE（Wave 4 Track-4 P1）独立事前验收锁测（J2-03）：
// 1. 认证、CSRF 与最小角色权限：未登录 GET 返回 401；SUPPORT 只读角色 GET /api/ops/kyb/cases 与 /api/ops/compliance-registry 返回 canWrite:false 且原始注册号脱敏，POST 均被 403 拒绝；跨源 Origin 与请求体伪造 staffId 均失败关闭；
// 2. KYB 乐观锁复核与高危双人复核（1016）：OPERATIONS 提交 expectedVersion 匹配判定推进 version+1 并落盘 staff_action；并发过期 expectedVersion 返回 409 version_conflict 与脱敏最新快照；HIGH 风险 SECOND_PERSON 禁止同人自审，由 PLATFORM_ADMIN 终审生效；
// 3. O30/O46 数据处理活动只追加与数据地图（1017）：GET/POST /api/ops/compliance-registry 直连真库读写 processing_activity 与 O46 保留期联表视图，未知 subprocessorCodes 返回 422，倒退 effectiveFromIso 返回 409。

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import type { Db } from '../../../packages/db/src/index.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as getComplianceRegistry, POST as postComplianceRegistry } from '../src/app/api/ops/compliance-registry/route'
import { POST as postFinalizeKybAction } from '../src/app/api/ops/kyb/actions/[staffActionId]/finalize/route'
import { POST as postKybDecision } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as getKybCases } from '../src/app/api/ops/kyb/cases/route'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, type StaffRole, signOpsSession } from '../src/server/staff-session'

const { cookieJar, getOpsDbMock } = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
  getOpsDbMock: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  }),
}))

const uid = (n: number) => `10190000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const OWNER_B = uid(12)

const STAFF_ADMIN_ID = uid(21)
const STAFF_OPS_ID = uid(22)
const STAFF_SUPPORT_ID = uid(23)

const CASE_A = uid(101)
const CASE_B = uid(102)
const UBO_A = uid(201)
const UBO_B = uid(202)
const DOC_A = uid(301)
const DOC_B = uid(302)

const RAW_REG_NO_A = 'SSM-SECRET-2026-8891'
const RAW_REG_NO_B = 'UEN-SECRET-2026-7742'
const ORIGIN = 'https://ops.example.test'

async function loginAsStaff(staffId: string, email: string, role: StaffRole): Promise<void> {
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!secret) throw new Error('Missing local ops session secret')
  const nowSec = Math.floor(Date.now() / 1000)
  const token = await signOpsSession(
    {
      staffId,
      email,
      role,
      staffRole: role,
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + 3600,
    },
    secret,
  )
  cookieJar.set(OPS_SESSION_COOKIE, token)
}

function jsonPost(path: string, body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

describe('OPS-KYB-PROCESSING-API-WIRE · 企业验证乐观锁与数据处理活动登记 API 路由真库验收', () => {
  let fx: TestDb
  let opsDb: Db
  let retentionPolicyId = ''

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    opsDb = createEntryDb(fx.appDriver, 'ops')
    getOpsDbMock.mockResolvedValue(opsDb)

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true)")
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'ops-wire-alpha', 'Wire Alpha Export Sdn. Bhd.', '接线阿尔法外贸', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'ops-wire-bravo', 'Wire Bravo Industrial Pte. Ltd.', '接线布拉沃工业', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'owner.a@ops-wire.example', 'Alpha Owner', now()),
           ($2::uuid, 'owner.b@ops-wire.example', 'Bravo Owner', now()),
           ($3::uuid, 'admin@ops-wire.example', '平台管理员', now()),
           ($4::uuid, 'ops@ops-wire.example', '风险运营专员', now()),
           ($5::uuid, 'support@ops-wire.example', '客服只读专员', now())`,
        [OWNER_A, OWNER_B, STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_SUPPORT_ID],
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
           ($3::uuid, 'SUPPORT')`,
        [STAFF_ADMIN_ID, STAFF_OPS_ID, STAFF_SUPPORT_ID],
      )

      for (const [caseId, tenantId, uboId, docId, regNo, legalName, idem] of [
        [CASE_A, TENANT_A, UBO_A, DOC_A, RAW_REG_NO_A, 'Wire Alpha Export Sdn. Bhd.', 'idem-wire-a'],
        [CASE_B, TENANT_B, UBO_B, DOC_B, RAW_REG_NO_B, 'Wire Bravo Industrial Pte. Ltd.', 'idem-wire-b'],
      ] as const) {
        await tx.query(`INSERT INTO kyb_case (id, tenant_id, status) VALUES ($1::uuid, $2::uuid, 'NOT_SUBMITTED')`, [caseId, tenantId])
        await tx.query(
          `INSERT INTO beneficial_owner (id, tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Lim Wei Jie', true, 100.00, 'MY', 'MY')`,
          [uboId, tenantId, caseId],
        )
        await tx.query(
          `INSERT INTO kyb_document (id, tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'REGISTRATION_CERT', $4, 'reg.pdf', 'application/pdf', 16384, repeat('b', 64))`,
          [docId, tenantId, caseId, `kyb/${tenantId}/reg.pdf`],
        )
        await tx.query(
          `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at)
           VALUES ($1::uuid, $2::uuid, 1, 'COMPANY', $3, 'SYNTH_SCREEN', '2026.1', $4, 'CLEAR', now())`,
          [tenantId, caseId, legalName, `${idem}-co`],
        )
        await tx.query(
          `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name, provider, scope_version, idempotency_key, status, completed_at)
           VALUES ($1::uuid, $2::uuid, 1, 'PERSON', $3::uuid, 'Lim Wei Jie', 'SYNTH_SCREEN', '2026.1', $4, 'CLEAR', now())`,
          [tenantId, caseId, uboId, `${idem}-ubo`],
        )
        await tx.query(
          `UPDATE kyb_case
              SET status = 'IN_REVIEW',
                  registration_country = 'MY',
                  registration_no = $3,
                  legal_name = $4,
                  legal_representative = 'Lim Wei Jie',
                  registered_address = '10 Jalan Sultan Ismail, Kuala Lumpur'
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, caseId, regNo, legalName],
        )
      }

      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [STAFF_ADMIN_ID])
      await tx.query(
        `INSERT INTO subprocessor (code, version, name, purpose, data_levels, locations, announced_at, effective_from, created_by)
         VALUES ('cloudflare', 1, 'Cloudflare', 'Edge security & bot defense', ARRAY['PUBLIC', 'PERSONAL'], ARRAY['SG', 'MY'], now() - interval '40 days', now() - interval '3 days', $1::uuid)
         ON CONFLICT (code, version) DO NOTHING`,
        [STAFF_ADMIN_ID],
      )

      const rp = await tx.query<{ id: string }>(`SELECT id FROM retention_policy WHERE country IS NULL ORDER BY created_at ASC LIMIT 1`)
      if (rp.rows[0]?.id) {
        retentionPolicyId = rp.rows[0].id
      } else {
        const ins = await tx.query<{ id: string }>(
          `INSERT INTO retention_policy (data_category, retention, anchor, is_minimum, merchant_adjustable)
           VALUES ('INQUIRY_AND_CONTACT', interval '12 months', 'LAST_ACTIVITY', false, 'NO')
           RETURNING id`,
        )
        retentionPolicyId = ins.rows[0]?.id ?? ''
      }
    })
  }, 180_000)

  afterAll(async () => {
    cookieJar.clear()
    vi.unstubAllEnvs()
    await fx?.close()
  })

  it('1. 未登录返回 401；SUPPORT 角色 GET 只读且注册号脱敏，POST 判定与追加活动均返回 403；跨源与伪造 staffId 失败关闭', async () => {
    cookieJar.clear()
    expect((await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases`))).status).toBe(401)
    expect((await getComplianceRegistry(new Request(`${ORIGIN}/api/ops/compliance-registry`))).status).toBe(401)

    await loginAsStaff(STAFF_SUPPORT_ID, 'support@ops-wire.example', 'SUPPORT')

    const kybRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?status=IN_REVIEW`))
    expect(kybRes.status).toBe(200)
    expect(kybRes.headers.get('cache-control')).toBe('private, no-store')
    const kybJson = await kybRes.json()
    expect(kybJson.canWrite).toBe(false)
    expect(kybJson.cases).toHaveLength(2)
    expect(JSON.stringify(kybJson)).not.toContain(RAW_REG_NO_A)
    expect(JSON.stringify(kybJson)).not.toContain(RAW_REG_NO_B)
    expect(kybJson.cases.map((c: { registrationNoMasked: string }) => c.registrationNoMasked).sort()).toEqual(['****7742', '****8891'])

    const forbiddenKybPost = await postKybDecision(
      jsonPost(`/api/ops/kyb/cases/${CASE_A}/decision`, {
        expectedVersion: 2,
        decision: 'APPROVED',
        reason: '客服角色尝试越权提交审核决定',
        idempotencyKey: 'idem-support-forbidden-kyb-01',
      }),
      { params: Promise.resolve({ caseId: CASE_A }) },
    )
    expect(forbiddenKybPost.status).toBe(403)

    const regGet = await getComplianceRegistry(new Request(`${ORIGIN}/api/ops/compliance-registry`))
    expect(regGet.status).toBe(200)
    expect((await regGet.json()).canWrite).toBe(false)

    const forbiddenRegPost = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        code: 'buyer_inquiry_intake',
        name: '买家询盘受理',
        purpose: '接收并转发独立站买家询盘至对应租户收件箱',
        legalBasis: 'CONTRACT',
        dataCategories: ['PERSONAL'],
        dataSubjects: ['BUYER'],
        subprocessorCodes: ['cloudflare'],
        locations: ['SG'],
        effectiveFromIso: '2026-12-01T00:00:00.000Z',
        reason: '客服角色尝试越权登记处理活动',
        idempotencyKey: 'idem-support-forbidden-reg-01',
      }),
    )
    expect(forbiddenRegPost.status).toBe(403)

    await loginAsStaff(STAFF_OPS_ID, 'ops@ops-wire.example', 'OPERATIONS')
    const crossOriginPost = await postComplianceRegistry(jsonPost('/api/ops/compliance-registry', { code: 'x' }, 'https://evil.example'))
    expect(crossOriginPost.status).toBe(403)

    const forgedStaffPost = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        staffId: STAFF_ADMIN_ID,
        code: 'forged_actor',
      }),
    )
    expect(forgedStaffPost.status).toBe(400)
  })

  it('2. OPERATIONS 乐观锁判定推进 version+1、过期版本 409 冲突返回脱敏最新快照，且高危 SECOND_PERSON 双人复核禁自审并终审生效', async () => {
    await loginAsStaff(STAFF_OPS_ID, 'ops@ops-wire.example', 'OPERATIONS')

    const singleRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?caseId=${CASE_A}`))
    expect(singleRes.status).toBe(200)
    const singleBody = await singleRes.json()
    expect(singleBody.canWrite).toBe(true)
    expect(singleBody.cases[0].version).toBe(2)

    const approveRes = await postKybDecision(
      jsonPost(`/api/ops/kyb/cases/${CASE_A}/decision`, {
        expectedVersion: 2,
        decision: 'APPROVED',
        reason: '注册文件、UBO 与制裁筛查均已核对一致，准予通过',
        idempotencyKey: 'idem-wire-ops-approve-case-a-v2',
        riskLevel: 'LOW',
        riskScore: 12,
      }),
      { params: Promise.resolve({ caseId: CASE_A }) },
    )
    expect(approveRes.status).toBe(200)
    const approveBody = await approveRes.json()
    expect(approveBody.status).toBe('EFFECTIVE')
    expect(approveBody.previousVersion).toBe(2)
    expect(approveBody.committedVersion).toBe(3)
    expect(approveBody.kybCase.status).toBe('APPROVED')
    expect(approveBody.kybCase.registrationNoMasked).toBe('****8891')
    expect(JSON.stringify(approveBody)).not.toContain(RAW_REG_NO_A)

    // 使用旧 expectedVersion=2 重提：返回 409 version_conflict 并携带脱敏最新快照（version=3）
    const conflictRes = await postKybDecision(
      jsonPost(`/api/ops/kyb/cases/${CASE_A}/decision`, {
        expectedVersion: 2,
        decision: 'NEEDS_INFO',
        reason: '并发旧标签页尝试按旧版本提交补件要求',
        idempotencyKey: 'idem-wire-ops-stale-conflict-a',
      }),
      { params: Promise.resolve({ caseId: CASE_A }) },
    )
    expect(conflictRes.status).toBe(409)
    const conflictBody = await conflictRes.json()
    expect(conflictBody.conflictCode).toBe('version_conflict')
    expect(conflictBody.expectedVersion).toBe(2)
    expect(conflictBody.latestVersion).toBe(3)
    expect(conflictBody.latestCase.status).toBe('APPROVED')
    expect(JSON.stringify(conflictBody)).not.toContain(RAW_REG_NO_A)

    // CASE_B：发起 HIGH 风险 SECOND_PERSON 复核 -> PENDING_REVIEW（version 仍为 2）
    const highRiskRes = await postKybDecision(
      jsonPost(`/api/ops/kyb/cases/${CASE_B}/decision`, {
        expectedVersion: 2,
        decision: 'REJECTED',
        reason: '高风险跨境贸易背景异常，申请双人复核驳回',
        idempotencyKey: 'idem-wire-ops-high-risk-b-v2',
        riskLevel: 'HIGH',
        riskScore: 89,
        staffRiskLevel: 'HIGH',
        reviewMode: 'SECOND_PERSON',
      }),
      { params: Promise.resolve({ caseId: CASE_B }) },
    )
    expect(highRiskRes.status).toBe(200)
    const highRiskBody = await highRiskRes.json()
    expect(highRiskBody.status).toBe('PENDING_REVIEW')
    expect(highRiskBody.committedVersion).toBe(2)
    const pendingActionId = highRiskBody.staffActionId as string

    // 发起人本人自审被 403 拦截
    const selfReviewRes = await postFinalizeKybAction(
      jsonPost(`/api/ops/kyb/actions/${pendingActionId}/finalize`, {
        expectedVersion: 2,
        reviewNote: '发起人尝试自行批准双人复核',
      }),
      { params: Promise.resolve({ staffActionId: pendingActionId }) },
    )
    expect(selfReviewRes.status).toBe(403)

    // 切换另一名授权人员 PLATFORM_ADMIN 终审通过 -> version 推进为 3 且状态变为 REJECTED
    await loginAsStaff(STAFF_ADMIN_ID, 'admin@ops-wire.example', 'PLATFORM_ADMIN')
    const finalizeRes = await postFinalizeKybAction(
      jsonPost(`/api/ops/kyb/actions/${pendingActionId}/finalize`, {
        expectedVersion: 2,
        reviewNote: '第二人独立核实异常证据属实，批准驳回决定',
      }),
      { params: Promise.resolve({ staffActionId: pendingActionId }) },
    )
    expect(finalizeRes.status).toBe(200)
    const finalizeBody = await finalizeRes.json()
    expect(finalizeBody.status).toBe('EFFECTIVE')
    expect(finalizeBody.committedVersion).toBe(3)
    expect(finalizeBody.kybCase.status).toBe('REJECTED')
    expect(JSON.stringify(finalizeBody)).not.toContain(RAW_REG_NO_B)
  })

  it('3. GET/POST /api/ops/compliance-registry 真实读写 processing_activity 与 O46 数据地图，拦截未知子处理方(422)与倒退生效时间(409)', async () => {
    await loginAsStaff(STAFF_OPS_ID, 'ops@ops-wire.example', 'OPERATIONS')

    const v1Res = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        code: 'buyer_inquiry_routing',
        name: '买家公开询盘边缘防刷与路由入库',
        purpose: '校验 Turnstile 并将买家询盘按域名写入对应租户收件箱',
        legalBasis: 'CONTRACT',
        dataCategories: ['PUBLIC', 'PERSONAL'],
        dataSubjects: ['BUYER', 'MERCHANT_MEMBER'],
        retentionPolicyId,
        subprocessorCodes: ['cloudflare'],
        locations: ['SG', 'MY'],
        effectiveFromIso: '2026-12-10T00:00:00.000Z',
        reason: '上线 O30 首版买家询盘处理活动登记',
        idempotencyKey: 'idem-wire-pa-inquiry-v1-0001',
      }),
    )
    expect(v1Res.status).toBe(201)
    const v1Body = await v1Res.json()
    expect(v1Body.activity.version).toBe(1)
    expect(v1Body.staffActionId).toBeTruthy()

    // 未知 subprocessorCodes -> 422 unknown_subprocessor_codes
    const unknownSubRes = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        code: 'buyer_inquiry_routing',
        name: '买家公开询盘边缘防刷与路由入库',
        purpose: '测试未登记子处理方拦截',
        legalBasis: 'CONTRACT',
        dataCategories: ['PERSONAL'],
        dataSubjects: ['BUYER'],
        subprocessorCodes: ['cloudflare', 'unregistered-vendor'],
        locations: ['SG'],
        effectiveFromIso: '2026-12-15T00:00:00.000Z',
        reason: '验证未知子处理方代码硬拦截',
        idempotencyKey: 'idem-wire-pa-unknown-sub-01',
      }),
    )
    expect(unknownSubRes.status).toBe(422)
    const unknownSubBody = await unknownSubRes.json()
    expect(unknownSubBody.validationCode).toBe('unknown_subprocessor_codes')
    expect(unknownSubBody.unknownCodes).toEqual(['unregistered-vendor'])

    // 倒退 effectiveFromIso -> 409 effective_from_before_previous
    const backdatedRes = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        code: 'buyer_inquiry_routing',
        name: '买家公开询盘边缘防刷与路由入库',
        purpose: '测试生效时间倒退拦截',
        legalBasis: 'CONTRACT',
        dataCategories: ['PERSONAL'],
        dataSubjects: ['BUYER'],
        subprocessorCodes: ['cloudflare'],
        locations: ['SG'],
        effectiveFromIso: '2026-12-01T00:00:00.000Z',
        reason: '验证新版本生效时间早于上一版本时硬拦截',
        idempotencyKey: 'idem-wire-pa-backdated-0001',
      }),
    )
    expect(backdatedRes.status).toBe(409)
    expect((await backdatedRes.json()).conflictCode).toBe('effective_from_before_previous')

    // 追加合法 v2 -> version=2，且 GET /api/ops/compliance-registry?locationCountry=SG 读回最新 O46 数据地图与保留期联表字段
    const v2Res = await postComplianceRegistry(
      jsonPost('/api/ops/compliance-registry', {
        code: 'buyer_inquiry_routing',
        name: '买家公开询盘边缘防刷与路由入库（v2）',
        purpose: '补充新加坡主库存储与保留期策略锚点映射',
        legalBasis: 'CONTRACT',
        dataCategories: ['PUBLIC', 'PERSONAL'],
        dataSubjects: ['BUYER'],
        retentionPolicyId,
        subprocessorCodes: ['cloudflare'],
        locations: ['SG'],
        effectiveFromIso: '2026-12-20T00:00:00.000Z',
        reason: '升级买家询盘处理活动至 v2',
        idempotencyKey: 'idem-wire-pa-inquiry-v2-0002',
      }),
    )
    expect(v2Res.status).toBe(201)
    expect((await v2Res.json()).activity.version).toBe(2)

    const listRes = await getComplianceRegistry(new Request(`${ORIGIN}/api/ops/compliance-registry?code=buyer_inquiry_routing&locationCountry=SG`))
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json()
    expect(listBody.canWrite).toBe(true)
    expect(listBody.activities).toHaveLength(2)
    const mapped = listBody.dataMap.find((m: { code: string }) => m.code === 'buyer_inquiry_routing')
    expect(mapped).toBeDefined()
    expect(mapped.version).toBe(2)
    expect(mapped.retentionDataCategory).toBeTruthy()
  })
})
