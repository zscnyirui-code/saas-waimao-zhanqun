// ADM-KYB-SUBMISSIONS-PG 独立真库验收测试：
// 覆盖 POST /api/merchant/kyb/submissions（/settings/verification 100.00% UBO 提审 + /settings/kyb 材料提交/补件）、
// R-063 首次充值前置守卫、OWNER 专属权限与跨租户隔离、audit_log 落盘，以及 /settings 真库摘要注入与深链。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as AdminSession | null,
  getDb: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))

import { GET as getKybStatus } from '@/app/api/merchant/kyb/status/route'
import { POST as postKybSubmission } from '@/app/api/merchant/kyb/submissions/route'
import { loadLiveSettingsHydrationSummary } from '@/server/kyb-submission'

const ORIGIN = 'https://admin.neutral-host.test'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

interface SeededWorkspace {
  readonly tenantId: string
  readonly owner: AdminSession
  readonly admin: AdminSession
  readonly viewer: AdminSession
}

describe('ADM-KYB-SUBMISSIONS-PG · real PostgreSQL KYB submissions, status reload, RBAC, and /settings hydration', () => {
  let tdb: TestDb
  let db: Db

  async function platform<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, [...params])).rows
    })
  }

  async function seedWorkspace(slugPrefix: string, withCreditedTopup = true): Promise<SeededWorkspace> {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const adminId = randomUUID()
    const viewerId = randomUUID()
    const slug = `${slugPrefix}-${tenantId.slice(0, 8)}`

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, time_zone)
         VALUES ($1::uuid, $2, 'Shenzhen Horizon Luminaire Co., Ltd.', '深圳市远航照明制造有限公司', 'CN', 'lighting', '1.0', 'ACTIVE', 'Asia/Shanghai')`,
        [tenantId, slug],
      )
      for (const [uid, role] of [
        [ownerId, 'OWNER'],
        [adminId, 'ADMIN'],
        [viewerId, 'VIEWER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [
          uid,
          `${role.toLowerCase()}-${slug}@example.test`,
          `${role} User`,
        ])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, uid, role])
      }
      if (withCreditedTopup) {
        await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, 'USD', $2::uuid)", [tenantId, ownerId])
        await tx.query(
          `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
           VALUES ($1::uuid, 'USD', 'ONLINE', 10000, 'stripe', $2)`,
          [tenantId, `pi_${slug}`],
        )
        await tx.query("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1::uuid", [tenantId])
      }
    })

    return {
      tenantId,
      owner: { tenantId, userId: ownerId },
      admin: { tenantId, userId: adminId },
      viewer: { tenantId, userId: viewerId },
    }
  }

  async function submitJson(session: AdminSession | null, body: unknown, origin = ORIGIN, query = ''): Promise<Response> {
    ctx.session = session
    return postKybSubmission(
      new Request(`${ORIGIN}/api/merchant/kyb/submissions${query}`, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    )
  }

  async function readStatus(session: AdminSession): Promise<Response> {
    ctx.session = session
    return getKybStatus(new Request(`${ORIGIN}/api/merchant/kyb/status`, { method: 'GET' }))
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)

  beforeEach(() => {
    ctx.session = null
    ctx.getDb.mockReset().mockResolvedValue(db)
  })

  afterAll(async () => {
    await tdb?.close()
  })

  it('enforces 401 unauthenticated, 403 cross-origin, 403 non-OWNER RBAC, 400 validation, and 412 R-063 first-topup precondition', async () => {
    const funded = await seedWorkspace('kyb-gates', true)
    const unfunded = await seedWorkspace('kyb-unfunded', false)

    const validPayload = {
      legalName: '深圳市远航照明制造有限公司',
      countryRegion: 'CN',
      registrationNumber: '91440300MA5FX8892K',
      legalRepresentative: '陈明远',
      registeredAddress: '广东省深圳市南山区粤海街道高新南一道 18 号',
      licenseFile: { name: 'business-license.pdf', size: 4096, type: 'application/pdf' },
      ubos: [
        {
          fullName: '陈明远',
          nationality: 'CN',
          residenceCountry: 'CN',
          ownershipBasisPoints: 10_000,
          isController: true,
        },
      ],
      totalBasisPoints: 10_000,
      uboDeclaration: true,
    }

    // 1. Unauthenticated -> 401
    expect((await submitJson(null, validPayload)).status).toBe(401)

    // 2. Cross-origin -> 403
    expect((await submitJson(funded.owner, validPayload, 'https://evil.example.test')).status).toBe(403)

    // 3. Query string rejected -> 400
    expect((await submitJson(funded.owner, validPayload, ORIGIN, '?tenantId=spoof')).status).toBe(400)

    // 4. Non-OWNER roles (ADMIN, VIEWER) without kyb.manage -> 403
    expect((await submitJson(funded.admin, validPayload)).status).toBe(403)
    expect((await submitJson(funded.viewer, validPayload)).status).toBe(403)

    // 5. UBO sum != 10000 bps -> 400
    const badUbo = await submitJson(funded.owner, {
      ...validPayload,
      ubos: [{ ...validPayload.ubos[0], ownershipBasisPoints: 9500 }],
      totalBasisPoints: 9500,
    })
    expect(badUbo.status).toBe(400)

    // 6. Oversized license file (> 10MB) -> 400
    const oversize = await submitJson(funded.owner, {
      ...validPayload,
      licenseFile: { name: 'huge.pdf', size: 10 * 1024 * 1024 + 1, type: 'application/pdf' },
    })
    expect(oversize.status).toBe(400)

    // 7. Unfunded workspace without CREDITED topup -> 412 precondition_failed (R-063)
    const precond = await submitJson(unfunded.owner, validPayload)
    expect(precond.status).toBe(412)
  })

  it('persists /settings/verification 100.00% UBO submission (33.33 + 33.33 + 33.34), transitions status to IN_REVIEW, blocks replay while IN_REVIEW, isolates tenants, and hydrates /settings', async () => {
    const [wsA, wsB] = [await seedWorkspace('kyb-ver-a', true), await seedWorkspace('kyb-ver-b', true)]

    // Before submission: GET /api/merchant/kyb/status returns { case: null }
    expect(await (await readStatus(wsA.owner)).json()).toEqual({ case: null })

    const res = await submitJson(wsA.owner, {
      legalName: '深圳市远航照明制造有限公司',
      countryRegion: 'CN',
      registrationNumber: '91440300MA5FX8892K',
      legalRepresentative: '陈明远',
      registeredAddress: '广东省深圳市南山区粤海街道高新南一道 18 号',
      licenseFile: { name: 'horizon-license.pdf', size: 8192, type: 'application/pdf' },
      ubos: [
        { fullName: '陈明远', nationality: 'CN', residenceCountry: 'CN', ownershipBasisPoints: 3333, ownershipPct: 33.33, isUbo: true, isController: true },
        { fullName: '林志豪', nationality: 'CN', residenceCountry: 'SG', ownershipBasisPoints: 3333, ownershipPct: 33.33, isUbo: true, isController: false },
        { fullName: '吴雅琪', nationality: 'HK', residenceCountry: 'HK', ownershipBasisPoints: 3334, ownershipPct: 33.34, isUbo: true, isController: false },
      ],
      totalBasisPoints: 10_000,
      uboDeclaration: true,
      supplementRemark: '',
      isSupplement: false,
      isRecheck: false,
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as {
      submissionId: string
      submittedAt: string
      status: string
      nextPhase: string
      reviewMode: string
      reviewRound: number
    }
    expect(body.submissionId).toMatch(/^SUB-[A-F0-9]{6}$/)
    expect(body.submissionId).not.toMatch(UUID_RE)
    expect(body.status).toBe('IN_REVIEW')
    expect(body.nextPhase).toBe('IN_REVIEW')
    expect(body.reviewMode).toBe('MANUAL_QUEUE')
    expect(body.reviewRound).toBe(1)

    // Reloading GET /api/merchant/kyb/status reflects real persisted IN_REVIEW state
    const statusA = await (await readStatus(wsA.owner)).json()
    expect(statusA).toEqual({
      case: {
        status: 'IN_REVIEW',
        reviewRound: 1,
        appealUsed: false,
        nextReviewAt: null,
      },
    })

    // Tenant B still sees { case: null } (strict tenant isolation)
    expect(await (await readStatus(wsB.owner)).json()).toEqual({ case: null })

    // Duplicate submission while IN_REVIEW -> 409 conflict
    const dup = await submitJson(wsA.owner, {
      legalName: '深圳市远航照明制造有限公司',
      countryRegion: 'CN',
      registrationNumber: '91440300MA5FX8892K',
      legalRepresentative: '陈明远',
      registeredAddress: '广东省深圳市南山区粤海街道高新南一道 18 号',
      licenseFile: { name: 'horizon-license.pdf', size: 8192, type: 'application/pdf' },
      uboDeclaration: true,
    })
    expect(dup.status).toBe(409)

    // Verify PostgreSQL rows in kyb_case, kyb_document, beneficial_owner, and audit_log
    const [caseRow] = await platform<{ status: string; legal_name: string; registration_no: string; submitted_by: string }>(
      'SELECT status, legal_name, registration_no, submitted_by::text AS submitted_by FROM kyb_case WHERE tenant_id = $1::uuid',
      [wsA.tenantId],
    )
    expect(caseRow).toMatchObject({
      status: 'IN_REVIEW',
      legal_name: '深圳市远航照明制造有限公司',
      registration_no: '91440300MA5FX8892K',
      submitted_by: wsA.owner.userId,
    })

    const docs = await db.asTenant({ ...wsA.owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ doc_type: string; file_name: string }>('SELECT doc_type, file_name FROM kyb_document WHERE tenant_id = $1::uuid', [
        wsA.tenantId,
      ])
      return r.rows
    })
    expect(docs).toEqual([{ doc_type: 'REGISTRATION_CERT', file_name: 'horizon-license.pdf' }])

    const ubos = await db.asTenant({ ...wsA.owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ full_name: string; is_ubo: boolean; is_controller: boolean; ownership_pct: string }>(
        'SELECT full_name, is_ubo, is_controller, ownership_pct::text AS ownership_pct FROM beneficial_owner WHERE tenant_id = $1::uuid ORDER BY full_name',
        [wsA.tenantId],
      )
      return r.rows
    })
    expect(ubos).toHaveLength(3)
    expect(ubos.every((u) => u.is_ubo)).toBe(true)

    const audits = await platform<{ action: string; target_type: string }>(
      "SELECT action, target_type FROM audit_log WHERE tenant_id = $1::uuid AND action = 'kyb.submitted'",
      [wsA.tenantId],
    )
    expect(audits).toEqual([{ action: 'kyb.submitted', target_type: 'kyb_case' }])

    // Verify /settings live hydration summary loads real tenant & kyb_case fields
    const summary = await loadLiveSettingsHydrationSummary(db, wsA.owner)
    expect(summary?.companyFallback).toMatchObject({
      nameZh: '深圳市远航照明制造有限公司',
      nameEn: 'Shenzhen Horizon Luminaire Co., Ltd.',
      timeZone: 'Asia/Shanghai',
    })
    expect(summary?.kyb).toMatchObject({
      status: 'IN_REVIEW',
      legalName: '深圳市远航照明制造有限公司',
      registrationNumber: '91440300MA5FX8892K',
      legalRepresentative: '陈明远',
      licenseFileName: 'horizon-license.pdf',
    })
  })

  it('supports /settings/kyb simplified payload submission and NEEDS_INFO supplement resubmission with ticket note', async () => {
    const ws = await seedWorkspace('kyb-portal', true)

    // 1. Submit via /settings/kyb payload shape (no explicit ubos array or registeredAddress)
    const initialRes = await submitJson(ws.owner, {
      legalName: 'Nordic Luminaire Pte. Ltd.',
      registrationNumber: '202412345K',
      countryRegion: 'SG',
      legalRepresentative: 'Tan Wei Ming',
      uboDeclaration: true,
      licenseFile: { name: 'acra-bizfile.png', size: 3072, type: 'image/png' },
      supplementRemark: '',
      isSupplement: false,
    })
    expect(initialRes.status).toBe(201)
    expect((await (await readStatus(ws.owner)).json()).case.status).toBe('IN_REVIEW')

    // 2. Platform reviewer requests supplement (IN_REVIEW -> NEEDS_INFO)
    await platform("UPDATE kyb_case SET status = 'NEEDS_INFO', decision_reason = 'Please upload higher resolution ACRA extract' WHERE tenant_id = $1::uuid", [
      ws.tenantId,
    ])
    expect((await (await readStatus(ws.owner)).json()).case.status).toBe('NEEDS_INFO')

    // 3. Merchant submits supplement from /settings/kyb -> transitions NEEDS_INFO -> IN_REVIEW + creates KYB ticket note
    const suppRes = await submitJson(ws.owner, {
      legalName: 'Nordic Luminaire Pte. Ltd.',
      registrationNumber: '202412345K',
      countryRegion: 'SG',
      legalRepresentative: 'Tan Wei Ming',
      uboDeclaration: true,
      licenseFile: { name: 'acra-bizfile-hd.pdf', size: 6144, type: 'application/pdf' },
      supplementRemark: 'Uploaded stamped high-resolution ACRA extract.',
      isSupplement: true,
    })
    expect(suppRes.status).toBe(201)
    expect((await (await readStatus(ws.owner)).json()).case.status).toBe('IN_REVIEW')

    const tickets = await platform<{ category: string; subject: string }>('SELECT category, subject FROM ticket WHERE tenant_id = $1::uuid', [ws.tenantId])
    expect(tickets).toEqual([{ category: 'KYB', subject: 'KYB submission supplement note' }])
  })
})
