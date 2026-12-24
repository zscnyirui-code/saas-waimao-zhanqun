// Track 3 OPS:/enforcement real PostgreSQL verification:
// Verifies GET /api/ops/enforcement matches parseEnforcementSnapshotPayload (source, category, description,
// kind, policyCode, merchantNotice, pendingReviews, canWrite, qaTenantIds isolation, category/keyword filters)
// and POST /api/ops/enforcement/{triage,actions,reviews,reviews/revoke,closures} persist to PostgreSQL.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as postAction } from '../src/app/api/ops/enforcement/actions/route'
import { POST as postClosure } from '../src/app/api/ops/enforcement/closures/route'
import { POST as postReviewRevoke } from '../src/app/api/ops/enforcement/reviews/revoke/route'
import { POST as postReviewApprove } from '../src/app/api/ops/enforcement/reviews/route'
import { GET as getSnapshot } from '../src/app/api/ops/enforcement/route'
import { POST as postTriage } from '../src/app/api/ops/enforcement/triage/route'
import { parseEnforcementSnapshotPayload, toShortEntityRef } from '../src/app/enforcement/enforcement-model'
import { OPS_SESSION_COOKIE, type OpsStaffRole, type StaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-enforcement-snapshot-endpoints-secret-2026'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0e550000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const ADMIN = uid(21)
const SECOND_OPS = uid(22)
const SUPPORT = uid(23)
const REVIEWER = uid(24)
const QA_SESSION_ID = uid(55)
const REPORT_A = uid(101)
const REPORT_B = uid(102)

const { getOpsDbMock, jar } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  jar: new Map<string, string>(),
}))

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: () => true,
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  }),
}))

let tdb: TestDb

async function signIn(
  staffId: string,
  email: string,
  role: OpsStaffRole,
  qaOpts?: { sessionId: string; staffRole: StaffRole; qaTenantIds: readonly string[] },
) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId,
        email,
        role,
        mfaVerified: true,
        iat: now,
        exp: now + (qaOpts ? 600 : 3600),
        ...(qaOpts ? { sessionId: qaOpts.sessionId, staffRole: qaOpts.staffRole, qaTenantIds: qaOpts.qaTenantIds } : {}),
      },
      SECRET,
    ),
  )
}

const postJson = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  })

const getReq = (query = '') =>
  new Request(`${ORIGIN}/api/ops/enforcement${query}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@platform.test')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-pass-2026')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_B)
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES
      ('${TENANT_A}', 'alpha-valve', 'Alpha Valve Manufacturing Sdn Bhd', 'Alpha Valve', 'MY', 'machinery', '1.0', 'ACTIVE'),
      ('${TENANT_B}', 'beta-solar', 'Beta Solar Exports Co', 'Beta Solar', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
      ('${ADMIN}', 'admin@platform.test', 'Admin One', now()),
      ('${SECOND_OPS}', 'ops2@platform.test', 'Ops Two', now()),
      ('${SUPPORT}', 'support@platform.test', 'Support Staff', now()),
      ('${REVIEWER}', 'reviewer@platform.test', 'QA Reviewer', now());
    INSERT INTO staff_account (user_id, role) VALUES
      ('${ADMIN}', 'PLATFORM_ADMIN'),
      ('${SECOND_OPS}', 'OPERATIONS'),
      ('${SUPPORT}', 'SUPPORT'),
      ('${REVIEWER}', 'REVIEWER');
    INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
    VALUES ('${QA_SESSION_ID}', '${REVIEWER}', 'OPS', decode(repeat('ef', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes');
    SELECT set_config('app.staff_id', '${ADMIN}', false), set_config('app.access_reason', 'seed enforcement reports', false);
    INSERT INTO abuse_report (id, source, category, target_url, description, reporter_email, dedupe_key)
    VALUES
      ('${REPORT_A}', 'EMAIL', 'COUNTERFEIT', 'https://alpha-valve.example/products/v1?sig=secret123', 'Counterfeit trademarked industrial valve listing', 'whistleblower@buyer.example', 'email-msg-alpha-001'),
      ('${REPORT_B}', 'SITE_FOOTER', 'FRAUD', 'https://beta-solar.example/pay', 'Suspected advance-fee invoice impersonation', 'buyer2@buyer.example', 'footer-beta-002');
    UPDATE abuse_report SET tenant_id = '${TENANT_B}', status = 'IN_REVIEW' WHERE id = '${REPORT_B}';
    RESET app.staff_id;
    RESET app.access_reason;
    RESET ROLE;
  `)
}, 180_000)

beforeEach(() => jar.clear())

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/enforcement snapshot schema alignment and write endpoints', () => {
  it('triages unbound report, issues warning, queues and dual-approves SITE_FREEZE, closes report, and round-trips cleanly through parseEnforcementSnapshotPayload', async () => {
    await signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')

    // 1. Initial snapshot preserves real source, category, and redacted description (never collapsing to OTHER / empty)
    const snapRes1 = await getSnapshot(getReq())
    expect(snapRes1.status).toBe(200)
    const parsed1 = parseEnforcementSnapshotPayload(await snapRes1.json(), { currentRole: 'PLATFORM_ADMIN' })
    expect(parsed1.ok).toBe(true)
    if (!parsed1.ok) throw new Error('expected snapshot parse ok')
    expect(parsed1.snapshot.canWrite).toBe(true)

    const itemA = parsed1.snapshot.queueItems.find((q) => q.shortRef === toShortEntityRef(REPORT_A, 'QUE'))
    expect(itemA).toBeDefined()
    expect(itemA?.source).toBe('EMAIL')
    expect(itemA?.category).toBe('COUNTERFEIT')
    expect(itemA?.categorySummary).toContain('Counterfeit trademarked industrial valve listing')
    expect(itemA?.categorySummary).not.toContain('whistleblower@buyer.example')
    expect(itemA?.targetHostPath).not.toContain('sig=secret123')

    // 2. Triage report A to TENANT_A via POST /api/ops/enforcement/triage using short refs
    const triageRes = await postTriage(
      postJson('/api/ops/enforcement/triage', {
        queueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        tenantShortRef: toShortEntityRef(TENANT_A, 'TNT'),
        auditRef: 'AUD-20261224-0001',
      }),
    )
    expect(triageRes.status).toBe(200)

    // Reassigning already-bound report A to TENANT_B is blocked with 409
    const tamperRes = await postTriage(
      postJson('/api/ops/enforcement/triage', {
        queueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        tenantShortRef: toShortEntityRef(TENANT_B, 'TNT'),
      }),
    )
    expect(tamperRes.status).toBe(409)

    // 3. Issue WARNING via POST /api/ops/enforcement/actions and verify snapshot preserves kind, policyCode, merchantNotice
    const warnRes = await postAction(
      postJson('/api/ops/enforcement/actions', {
        enforcementShortRef: 'ENF-WARN01',
        auditRef: 'AUD-WARN01',
        tenantShortRef: toShortEntityRef(TENANT_A, 'TNT'),
        linkedQueueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        kind: 'WARNING',
        policyCode: 'COUNTERFEIT',
        merchantNotice: 'Remove counterfeit trademarked valve claims within 24 hours; single appeal available.',
        internalReason: 'Verified counterfeit brand markings on product gallery',
      }),
    )
    expect(warnRes.status).toBe(200)

    // 4. Submit high-risk SITE_FREEZE -> enters pendingReviews in GET /api/ops/enforcement (not hardcoded empty!)
    const freezeQueueRes = await postAction(
      postJson('/api/ops/enforcement/actions', {
        enforcementShortRef: 'ENF-FRZ001',
        auditRef: 'AUD-FRZ001',
        tenantShortRef: toShortEntityRef(TENANT_A, 'TNT'),
        linkedQueueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        kind: 'SITE_FREEZE',
        policyCode: 'COUNTERFEIT',
        merchantNotice: 'Storefront frozen due to repeated counterfeit brand listings; single appeal permitted.',
        internalReason: 'Escalating repeated counterfeit violation to site freeze',
      }),
    )
    expect(freezeQueueRes.status).toBe(200)

    const snapRes2 = await getSnapshot(getReq('?category=COUNTERFEIT&keyword=Alpha'))
    expect(snapRes2.status).toBe(200)
    const parsed2 = parseEnforcementSnapshotPayload(await snapRes2.json(), { currentRole: 'PLATFORM_ADMIN' })
    expect(parsed2.ok).toBe(true)
    if (!parsed2.ok) throw new Error('expected snapshot parse ok')

    expect(parsed2.snapshot.queueItems.every((q) => q.category === 'COUNTERFEIT')).toBe(true)
    expect(parsed2.snapshot.pendingReviews).toHaveLength(1)
    const pendingReview = parsed2.snapshot.pendingReviews[0]
    expect(pendingReview?.kind).toBe('SITE_FREEZE')
    expect(pendingReview?.policyCode).toBe('COUNTERFEIT')
    expect(pendingReview?.merchantNotice).toContain('Storefront frozen due to repeated counterfeit')

    // Initiator self-review via POST /api/ops/enforcement/reviews is rejected with 403
    const selfApprove = await postReviewApprove(
      postJson('/api/ops/enforcement/reviews', {
        reviewId: pendingReview?.reviewId,
        reviewReason: 'Attempting self-approval',
      }),
    )
    expect(selfApprove.status).toBe(403)

    // Second staff approves via POST /api/ops/enforcement/reviews using scrubbed REV-XXXXXX short ref
    await signIn(SECOND_OPS, 'ops2@platform.test', 'OPERATIONS')
    const secondApprove = await postReviewApprove(
      postJson('/api/ops/enforcement/reviews', {
        reviewId: pendingReview?.reviewId,
        reviewReason: 'Second-person verification confirmed counterfeit evidence',
      }),
    )
    expect(secondApprove.status).toBe(200)

    const snapRes3 = await getSnapshot(getReq())
    const parsed3 = parseEnforcementSnapshotPayload(await snapRes3.json(), { currentRole: 'OPERATIONS' })
    if (!parsed3.ok) throw new Error('expected snapshot parse ok')
    expect(parsed3.snapshot.pendingReviews).toHaveLength(0)

    const freezeAction = parsed3.snapshot.activeActions.find((a) => a.kind === 'SITE_FREEZE')
    expect(freezeAction).toBeDefined()
    expect(freezeAction?.policyCode).toBe('COUNTERFEIT')
    expect(freezeAction?.merchantNotice).toContain('Storefront frozen due to repeated counterfeit')
    expect(parsed3.snapshot.tenants.find((t) => t.shortRef === toShortEntityRef(TENANT_A, 'TNT'))?.siteStatus).toBe('FROZEN')

    // 5. Close report A linking active SITE_FREEZE enforcement action via POST /api/ops/enforcement/closures
    const closeRes = await postClosure(
      postJson('/api/ops/enforcement/closures', {
        closureRef: 'CLS-20261224-0001',
        auditRef: 'AUD-20261224-0009',
        queueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        reportShortRef: toShortEntityRef(REPORT_A, 'RPT'),
        enforcementShortRef: freezeAction?.shortRef,
        tenantShortRef: toShortEntityRef(TENANT_A, 'TNT'),
        resolutionNote: 'Site frozen after dual review and merchant notified of single appeal right',
      }),
    )
    expect(closeRes.status).toBe(200)

    // Repeat closure on already closed report is rejected with 409
    const dupCloseRes = await postClosure(
      postJson('/api/ops/enforcement/closures', {
        queueShortRef: toShortEntityRef(REPORT_A, 'QUE'),
        enforcementShortRef: freezeAction?.shortRef,
        resolutionNote: 'Duplicate close attempt',
      }),
    )
    expect(dupCloseRes.status).toBe(409)

    const snapRes4 = await getSnapshot(getReq())
    const parsed4 = parseEnforcementSnapshotPayload(await snapRes4.json(), { currentRole: 'OPERATIONS' })
    if (!parsed4.ok) throw new Error('expected snapshot parse ok')
    expect(parsed4.snapshot.queueItems.find((q) => q.shortRef === toShortEntityRef(REPORT_A, 'QUE'))?.status).toBe('CLOSED')
  })

  it('supports revoking pending review, blocks read-only SUPPORT writes with 403, and enforces qaTenantIds isolation on GET', async () => {
    // Queue a SITE_FREEZE on TENANT_B then revoke it
    await signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')
    const queueRes = await postAction(
      postJson('/api/ops/enforcement/actions', {
        enforcementShortRef: 'ENF-FRZ002',
        auditRef: 'AUD-FRZ002',
        tenantShortRef: toShortEntityRef(TENANT_B, 'TNT'),
        linkedQueueShortRef: toShortEntityRef(REPORT_B, 'QUE'),
        kind: 'SITE_FREEZE',
        policyCode: 'FRAUD',
        merchantNotice: 'Preliminary freeze queued for suspected advance-fee fraud investigation.',
        internalReason: 'Queued pending further payment slip verification',
      }),
    )
    expect(queueRes.status).toBe(200)
    const queuedJson = (await queueRes.json()) as { reviewId: string }

    const revokeRes = await postReviewRevoke(
      postJson('/api/ops/enforcement/reviews/revoke', {
        reviewId: queuedJson.reviewId,
        revokeReason: 'Merchant supplied verified bank wire authorization; revoking freeze request',
      }),
    )
    expect(revokeRes.status).toBe(200)

    // SUPPORT role receives canWrite: false on GET and 403 on write endpoints
    await signIn(SUPPORT, 'support@platform.test', 'SUPPORT')
    const supSnap = parseEnforcementSnapshotPayload(await (await getSnapshot(getReq())).json(), { currentRole: 'SUPPORT' })
    expect(supSnap.ok && supSnap.snapshot.canWrite).toBe(false)

    const supWrite = await postAction(
      postJson('/api/ops/enforcement/actions', {
        tenantShortRef: toShortEntityRef(TENANT_B, 'TNT'),
        kind: 'WARNING',
        policyCode: 'FRAUD',
        merchantNotice: 'Unauthorized warning attempt from support role.',
        internalReason: 'Should fail RBAC check',
      }),
    )
    expect(supWrite.status).toBe(403)

    // Restricted QA session scoped to TENANT_B never sees TENANT_A or REPORT_A
    await signIn(REVIEWER, 'reviewer@platform.test', 'REVIEWER', {
      sessionId: QA_SESSION_ID,
      staffRole: 'REVIEWER',
      qaTenantIds: [TENANT_B],
    })
    const qaRes = await getSnapshot(getReq())
    expect(qaRes.status).toBe(200)
    const qaParsed = parseEnforcementSnapshotPayload(await qaRes.json(), { currentRole: 'REVIEWER' })
    expect(qaParsed.ok).toBe(true)
    if (!qaParsed.ok) throw new Error('expected qa snapshot parse ok')
    expect(qaParsed.snapshot.canWrite).toBe(false)
    expect(qaParsed.snapshot.tenants.map((t) => t.shortRef)).toEqual([toShortEntityRef(TENANT_B, 'TNT')])
    expect(qaParsed.snapshot.queueItems.map((q) => q.shortRef)).toEqual([toShortEntityRef(REPORT_B, 'QUE')])
    expect(qaParsed.snapshot.activeActions).toHaveLength(0)
  })
})
