// OPS:/tenant-offboard：真实 PostgreSQL 读取（retention_policy / official_request / deletion_record）与五子系统退场清理 / 保全拦截 / 权限负例测试。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST as postPurge } from '../src/app/api/ops/tenant-offboard/[workflowId]/purge/route'
import { POST as postRetry } from '../src/app/api/ops/tenant-offboard/[workflowId]/retry-failed/route'
import { GET } from '../src/app/api/ops/tenant-offboard/route'
import { parseTenantOffboardSnapshotPayload, toShortEntityRef } from '../src/app/tenant-offboard/tenant-offboard-model'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-offboard-live-test-signing-secret-01'
const ORIGIN = 'https://ops.example.test'
const ADMIN_ID = 'e7100000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'e7100000-0000-4000-8000-000000000002'
const CLOSED_READY = 'a7100000-0000-4000-8000-000000000011'
const CLOSED_HELD = 'a7100000-0000-4000-8000-000000000012'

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
         ($1, 'admin@offboard.example', 'Risk Admin', now()),
         ($2, 'viewer@offboard.example', 'Read Viewer', now())`,
      [ADMIN_ID, REVIEWER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN_ID, REVIEWER_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'closed-ready-co', 'Closed Ready Industrial Sdn Bhd', 'Closed Ready Co', 'MY', 'lighting', '1.0', 'CLOSED'),
         ($2, 'closed-held-co', 'Closed Held Precision Pte Ltd', 'Closed Held Co', 'SG', 'lighting', '1.0', 'CLOSED')`,
      [CLOSED_READY, CLOSED_HELD],
    )
    await tx.query(
      `INSERT INTO official_request (tenant_id, authority, jurisdiction, request_type, reference_no, received_via, summary, status)
       VALUES ($1, 'MCMC Cyber Investigation Unit', 'MY', 'DATA_PRESERVATION', 'LH-2026-9910', 'PORTAL', 'Preserve closed tenant records pending investigation', 'RECEIVED')`,
      [CLOSED_HELD],
    )
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/tenant-offboard live PostgreSQL snapshot and purge endpoints', () => {
  it('loads stored retention policies, flags active legal hold from official_request, blocks held purge (409) and read-only role (403), and persists deletion_record + audit_log', async () => {
    await signIn(ADMIN_ID, 'admin@offboard.example', 'OPS_SUPER_ADMIN')

    const snapRes = await GET(new Request(`${ORIGIN}/api/ops/tenant-offboard`))
    expect(snapRes.status).toBe(200)
    const rawSnap = await snapRes.json()
    const parsed = parseTenantOffboardSnapshotPayload(rawSnap)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.snapshot.retentionPolicies.length).toBeGreaterThanOrEqual(10)
    const heldShort = toShortEntityRef(CLOSED_HELD, 'OFB')
    const readyShort = toShortEntityRef(CLOSED_READY, 'OFB')

    const heldWf = parsed.snapshot.workflows.find((w) => w.workflowShortRef === heldShort)
    const readyWf = parsed.snapshot.workflows.find((w) => w.workflowShortRef === readyShort)
    expect(heldWf?.legalHoldActive).toBe(true)
    expect(heldWf?.overallStatus).toBe('legal_hold_blocked')
    expect(heldWf?.legalHoldCaseRef).toBe('LH-2026-9910')
    expect(readyWf?.legalHoldActive).toBe(false)

    // Held tenant must be rejected with 409 conflict even if called directly
    const heldPurge = await postPurge(
      new Request(`${ORIGIN}/api/ops/tenant-offboard/${heldShort}/purge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          mode: 'INITIAL_PURGE',
          targetSubsystems: ['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'],
          ticketRef: 'OPS-2026-9001',
          reason: 'Attempt purge while under official preservation hold',
          otpCode: '123456',
          idempotencyKey: 'idem-held-block-01',
        }),
      }),
      { params: Promise.resolve({ workflowId: heldShort }) },
    )
    expect(heldPurge.status).toBe(409)

    // Read-only reviewer must be rejected with 403 forbidden
    await signIn(REVIEWER_ID, 'viewer@offboard.example', 'OPS_READONLY')
    const viewerPurge = await postPurge(
      new Request(`${ORIGIN}/api/ops/tenant-offboard/${readyShort}/purge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          mode: 'INITIAL_PURGE',
          targetSubsystems: ['database'],
          ticketRef: 'OPS-2026-9002',
          reason: 'Readonly staff attempting purge execution',
          otpCode: '123456',
          idempotencyKey: 'idem-readonly-block-01',
        }),
      }),
      { params: Promise.resolve({ workflowId: readyShort }) },
    )
    expect(viewerPurge.status).toBe(403)

    // Authorized admin purges ready tenant (without CDN env -> honest pending_external + PARTIAL deletion_record)
    await signIn(ADMIN_ID, 'admin@offboard.example', 'OPS_SUPER_ADMIN')
    const okPurge = await postPurge(
      new Request(`${ORIGIN}/api/ops/tenant-offboard/${readyShort}/purge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          mode: 'INITIAL_PURGE',
          targetSubsystems: ['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'],
          ticketRef: 'OPS-2026-9003',
          reason: 'Completed 90-day offboard retention verification and purge',
          otpCode: '654321',
          idempotencyKey: 'idem-ready-purge-01',
        }),
      }),
      { params: Promise.resolve({ workflowId: readyShort }) },
    )
    expect(okPurge.status).toBe(200)
    const purgeBody = await okPurge.json()
    expect(purgeBody.overallStatus).toBe('pending_external')

    // Retry endpoint also works and writes audit_log
    const retryRes = await postRetry(
      new Request(`${ORIGIN}/api/ops/tenant-offboard/${readyShort}/retry-failed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          mode: 'RETRY_FAILED_ONLY',
          targetSubsystems: ['social_grants'],
          ticketRef: 'OPS-2026-9003',
          reason: 'Retrying external grant revocation after initial purge',
          otpCode: '654321',
          idempotencyKey: 'idem-ready-retry-01',
        }),
      }),
      { params: Promise.resolve({ workflowId: readyShort }) },
    )
    expect(retryRes.status).toBe(200)

    // Reload snapshot and verify deletionAuditLogs persisted in PostgreSQL
    const afterRes = await GET(new Request(`${ORIGIN}/api/ops/tenant-offboard`))
    const afterParsed = parseTenantOffboardSnapshotPayload(await afterRes.json())
    expect(afterParsed.ok).toBe(true)
    if (!afterParsed.ok) return
    expect(afterParsed.snapshot.deletionAuditLogs.some((a) => a.ticketRef === 'OPS-2026-9003')).toBe(true)
  })

  it('refuses a wrong code from staff with an authenticator and records nothing', async () => {
    await signIn(ADMIN_ID, 'admin@offboard.example', 'OPS_SUPER_ADMIN')
    const bundle = generateOpsStaffTotpProvisioningBundle('admin@offboard.example')
    await enrollOpsStaffTotpFactorInDb(createEntryDb(tdb.appDriver, 'ops'), { staffId: ADMIN_ID, base32Key: bundle.base32Key })
    const readyShort = toShortEntityRef(CLOSED_READY, 'OFB')
    const retry = (otpCode: string, idempotencyKey: string) =>
      postRetry(
        new Request(`${ORIGIN}/api/ops/tenant-offboard/${readyShort}/retry-failed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
          body: JSON.stringify({
            mode: 'RETRY_FAILED_ONLY',
            targetSubsystems: ['mail_queue'],
            ticketRef: 'OPS-2026-9004',
            reason: 'Retry mail queue clean-up after initial purge',
            otpCode,
            idempotencyKey,
          }),
        }),
        { params: Promise.resolve({ workflowId: readyShort }) },
      )
    const records = async () => {
      let n = 0
      await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        n = (await tx.query('SELECT 1 FROM deletion_record')).rows.length
      })
      return n
    }
    const before = await records()
    const good = computeOpsStaffTotpCodeAt(bundle.base32Key)
    expect((await retry(good === '000000' ? '111111' : '000000', 'idem-wrong-code-01')).status).toBe(403)
    expect(await records()).toBe(before)
    expect((await retry(computeOpsStaffTotpCodeAt(bundle.base32Key), 'idem-good-code-01')).status).toBe(200)
  })
})
