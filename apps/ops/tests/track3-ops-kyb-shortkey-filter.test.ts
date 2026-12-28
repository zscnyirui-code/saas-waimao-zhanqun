// OPS:/kyb/[caseId]：真实路由支持 kyb-xxxxxx / KYB-XXXXXX 短码单件读取、复核判定提交、第二人待复核读取及 queueStatus/keyword 过滤。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as postKybDecision } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as getKybCases } from '../src/app/api/ops/kyb/cases/route'
import { toDomSafeKybKey, toShortKybRef } from '../src/app/kyb/kyb-review-model'
import { readPendingOpsKybReview } from '../src/server/ops-kyb-processing-api'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-kyb-shortkey-test-signing-secret-01'
const ORIGIN = 'https://ops.example.test'
const STAFF_FIRST = 'e7700000-0000-4000-8000-000000000001'
const STAFF_SECOND = 'e7700000-0000-4000-8000-000000000002'
const TENANT_A = 'a7700000-0000-4000-8000-000000000011'
const TENANT_B = 'a7700000-0000-4000-8000-000000000012'
const CASE_A = 'c7700000-0000-4000-8000-000000000021'
const CASE_B = 'c7700000-0000-4000-8000-000000000022'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

let tdb: TestDb

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'first@kyb-short.example', 'First Reviewer', now()),
         ($2, 'second@kyb-short.example', 'Second Reviewer', now())`,
      [STAFF_FIRST, STAFF_SECOND],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS'), ($2, 'PLATFORM_ADMIN')`, [STAFF_FIRST, STAFF_SECOND])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'kyb-penang', 'Penang Optics Sdn Bhd', 'Penang Optics', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'kyb-johor', 'Johor Ceramics Sdn Bhd', 'Johor Ceramics', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO kyb_case (id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at, risk_level) VALUES
         ($1, $3, 'Penang Optics Sdn Bhd', 'MY', '202001001122', 'Lim Wei', '12 George Town', 'IN_REVIEW', now() - interval '2 hours', 'LOW'),
         ($2, $4, 'Johor Ceramics Sdn Bhd', 'MY', '202001009988', 'Ahmad Zaki', '88 Johor Bahru', 'IN_REVIEW', now() - interval '1 hour', 'LOW')`,
      [CASE_A, CASE_B, TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key, status, completed_at) VALUES
         ($1, $2, 1, 'COMPANY', 'Johor Ceramics Sdn Bhd', 'SYNTH_SCREEN', '2026.1', 'scr-b-co', 'CLEAR', now())`,
      [TENANT_B, CASE_B],
    )
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/kyb/[caseId] short-key resolution and queueStatus/keyword filtering', () => {
  it('filters by queueStatus + keyword and accepts kyb-xxxxxx DOM-safe key on GET snapshot, POST decision, and second-person pending review', async () => {
    await signIn(STAFF_FIRST, 'first@kyb-short.example', 'OPS_RISK')

    const pendingQueueRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?queueStatus=PENDING&keyword=Penang`))
    expect(pendingQueueRes.status).toBe(200)
    const pendingBody = (await pendingQueueRes.json()) as { cases: { id: string }[] }
    expect(pendingBody.cases.map((c) => c.id)).toEqual([CASE_A])

    const safeKeyB = toDomSafeKybKey(CASE_B, 'kyb')
    const moveNeedsInfo = await postKybDecision(
      new Request(`${ORIGIN}/api/ops/kyb/cases/${encodeURIComponent(safeKeyB)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          expectedVersion: 1,
          decision: 'NEEDS_INFO',
          reason: 'Please upload certified company registration extract',
          idempotencyKey: 'kyb-shortkey-needsinfo-01',
        }),
      }),
      { params: Promise.resolve({ caseId: safeKeyB }) },
    )
    expect(moveNeedsInfo.status).toBe(200)

    const needsInfoRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?queueStatus=NEEDS_INFO`))
    expect(needsInfoRes.status).toBe(200)
    expect(((await needsInfoRes.json()) as { cases: { id: string }[] }).cases.map((c) => c.id)).toEqual([CASE_B])

    const safeKeyA = toDomSafeKybKey(CASE_A, 'kyb')
    const shortRefA = toShortKybRef(CASE_A, 'KYB')

    const directRes = await getKybCases(new Request(`${ORIGIN}/api/ops/kyb/cases?caseId=${encodeURIComponent(safeKeyA)}`))
    expect(directRes.status).toBe(200)
    const directCases = ((await directRes.json()) as { cases: { id: string; version: number }[] }).cases
    expect(directCases[0]?.id).toBe(CASE_A)
    const curVersion = directCases[0]?.version ?? 1

    const decideRes = await postKybDecision(
      new Request(`${ORIGIN}/api/ops/kyb/cases/${encodeURIComponent(safeKeyA)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          expectedVersion: curVersion,
          decision: 'REJECTED',
          reason: 'Corporate registry address mismatch confirmed',
          idempotencyKey: 'kyb-shortkey-decide-01',
          staffRiskLevel: 'HIGH',
          reviewMode: 'SECOND_PERSON',
        }),
      }),
      { params: Promise.resolve({ caseId: safeKeyA }) },
    )
    expect(decideRes.status).toBe(200)
    expect((await decideRes.json()).status).toBe('PENDING_REVIEW')

    const db = createEntryDb(tdb.appDriver, 'ops')
    const pendingForSecond = await readPendingOpsKybReview(db, { staffId: STAFF_SECOND, caseId: shortRefA })
    expect(pendingForSecond).toMatchObject({
      decision: 'REJECTED',
      expectedVersion: curVersion,
      canConfirm: true,
    })
  })
})
