// OPS:/compliance-registry + OPS:/notice-authority real PostgreSQL (PGlite) acceptance regression:
// 1. /api/ops/compliance-registry returns persisted subprocessors, retentionPolicies, policyVersions (legal_document_version),
//    and redacted COMPLIANCE_CONFIG_CHANGE auditHistory, supports idempotent POST replay without 23505 conflict,
//    ignores empty ?code=, accepts ISO-3166 alpha-2 country deep links (e.g. DE) on /compliance-registry, and blocks QA tenant-scoped sessions (403);
// 2. /api/ops/notice-authority/snapshot & intake block QA tenant-scoped sessions (403), honor server-side category & keyword (including NTC-/AUT- short IDs),
//    persist & read back requestedDataScopes on authority letters, verify letters with or without recorded requestedDataScopes,
//    redact staff actor/reviewer UUIDs into STF-* short refs while preserving dual-reviewer attribution, and populate merchant-safe audit summaries.

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as getCompliance, POST as postCompliance } from '../src/app/api/ops/compliance-registry/route'
import { POST as postNoticeIntake } from '../src/app/api/ops/notice-authority/intake/route'
import { POST as postNoticeMutate } from '../src/app/api/ops/notice-authority/mutations/route'
import { GET as getNoticeSnapshot } from '../src/app/api/ops/notice-authority/snapshot/route'
import { LiveComplianceRegistryReadback, parseLiveComplianceRegistryPayload } from '../src/app/compliance-registry/compliance-registry-live-workbench'
import OpsComplianceRegistryPage from '../src/app/compliance-registry/page'
import {
  exportMerchantAuditCsv,
  hasRawUuidLeakage,
  parseNoticeAuthoritySnapshotPayload,
  submitCounterNotice,
  verifyAuthorityLetterSourceAndScope,
} from '../src/app/notice-authority/notice-authority-model'
import OpsNoticeAuthorityPage from '../src/app/notice-authority/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, type StaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-compliance-notice-real-secret-01'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0c7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const STAFF_OPS = uid(21)
const STAFF_ADMIN = uid(22)
const STAFF_REVIEWER = uid(23)
const NOTICE_A = uid(101)
const LETTER_WITH_SCOPES = uid(201)
const LETTER_NO_SCOPES = uid(202)
const QA_SESSION_ID = 'f9900000-0000-4000-8000-000000000077'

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
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/',
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => () => 'Skip to content',
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb
let retentionPolicyId = ''

async function signIn(
  staffId: string,
  email: string,
  role: OpsStaffRole,
  options?: { readonly staffRole?: StaffRole; readonly qaTenantIds?: readonly string[] },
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
        exp: now + (options?.qaTenantIds ? 600 : 3600),
        ...(options?.staffRole ? { staffRole: options.staffRole } : {}),
        ...(options?.qaTenantIds ? { sessionId: QA_SESSION_ID, staffRole: 'REVIEWER' as const, qaTenantIds: options.qaTenantIds } : {}),
      },
      SECRET,
    ),
  )
}

function jsonPost(path: string, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@cn-real.test')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-pw-cn-real')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_A)

  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [STAFF_ADMIN])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1::uuid, 'cn-alpha', 'Alpha Precision GmbH', 'Alpha Precision', 'DE', 'lighting', '1.0', 'ACTIVE'),
         ($2::uuid, 'cn-beta', 'Beta Maritime Sdn Bhd', 'Beta Maritime', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1::uuid, 'ops@cn-real.test', 'Ops Handler', now()),
         ($2::uuid, 'admin@cn-real.test', 'Platform Admin', now()),
         ($3::uuid, 'reviewer@cn-real.test', 'Readonly Reviewer', now())`,
      [STAFF_OPS, STAFF_ADMIN, STAFF_REVIEWER],
    )
    await tx.query(
      `INSERT INTO staff_account (user_id, role) VALUES
         ($1::uuid, 'OPERATIONS'),
         ($2::uuid, 'PLATFORM_ADMIN'),
         ($3::uuid, 'REVIEWER')`,
      [STAFF_OPS, STAFF_ADMIN, STAFF_REVIEWER],
    )
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1::uuid, $2::uuid, 'OPS', decode(repeat('ab', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes')`,
      [QA_SESSION_ID, STAFF_REVIEWER],
    )
    await tx.query(
      `INSERT INTO subprocessor (code, version, name, purpose, data_levels, locations, announced_at, effective_from, created_by)
       VALUES ('cloudflare-edge', 1, 'Cloudflare Edge', 'Bot mitigation and CDN routing', ARRAY['PUBLIC', 'PERSONAL'], ARRAY['DE', 'SG'], now() - interval '35 days', now() - interval '3 days', $1::uuid)
       ON CONFLICT (code, version) DO NOTHING`,
      [STAFF_ADMIN],
    )
    await tx.query(
      `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
       VALUES ('DPA', '2026.12', '2026-12-01T00:00:00.000Z', true, 'Updated EU/SG subprocessor schedule')
       ON CONFLICT (doc_type, version) DO NOTHING`,
    )
    const rp = await tx.query<{ id: string }>(`SELECT id::text FROM retention_policy WHERE country IS NULL ORDER BY created_at ASC LIMIT 1`)
    retentionPolicyId = rp.rows[0]?.id ?? ''
    if (!retentionPolicyId) throw new Error('expected seeded retention_policy')
  })
}, 180_000)

beforeEach(() => jar.clear())

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/compliance-registry persisted sections, idempotent POST replay, and QA isolation', () => {
  it('returns persisted subprocessors, retentionPolicies, policyVersions, and redacted auditHistory, and replays identical idempotencyKey safely', async () => {
    await signIn(STAFF_OPS, 'ops@cn-real.test', 'OPERATIONS')

    const body = {
      code: 'de_buyer_edge_routing',
      name: 'DE Buyer Edge Routing',
      purpose: 'Route EU buyer inquiries through Frankfurt edge',
      legalBasis: 'CONTRACT',
      dataCategories: ['PUBLIC', 'PERSONAL'],
      dataSubjects: ['BUYER'],
      retentionPolicyId,
      subprocessorCodes: ['cloudflare-edge'],
      locations: ['DE', 'SG'],
      effectiveFromIso: '2026-12-10T00:00:00.000Z',
      reason: 'Register initial DE edge processing activity',
      idempotencyKey: 'idem-cn-real-de-routing-v1-0001',
    }

    const first = await postCompliance(jsonPost('/api/ops/compliance-registry', body))
    expect(first.status).toBe(201)
    const firstJson = (await first.json()) as { activity: { version: number; code: string }; staffActionId: string }
    expect(firstJson.activity.version).toBe(1)

    // Exact same idempotencyKey replay returns version 1 instead of crashing with 23505 -> 409 conflict
    const replay = await postCompliance(jsonPost('/api/ops/compliance-registry', body))
    expect(replay.status).toBe(201)
    const replayJson = (await replay.json()) as { activity: { version: number; code: string }; staffActionId: string }
    expect(replayJson.activity.version).toBe(1)
    expect(replayJson.staffActionId).toBe(firstJson.staffActionId)

    // Reusing the same idempotencyKey for a different activity code returns 409 conflict
    const mismatch = await postCompliance(jsonPost('/api/ops/compliance-registry', { ...body, code: 'other_activity_code' }))
    expect(mismatch.status).toBe(409)

    // Empty ?code= and ?jurisdiction=DE work cleanly without 400 invalid_input
    const getRes = await getCompliance(new Request(`${ORIGIN}/api/ops/compliance-registry?code=&jurisdiction=DE`))
    expect(getRes.status).toBe(200)
    const rawSnap = await getRes.json()
    const parsed = parseLiveComplianceRegistryPayload(rawSnap)
    expect(parsed).not.toBeNull()
    expect(parsed?.subprocessors.some((s) => s.code === 'cloudflare-edge')).toBe(true)
    expect(parsed?.retentionPolicies.some((r) => r.id === retentionPolicyId)).toBe(true)
    expect(parsed?.policyVersions.some((p) => p.docType === 'DPA' && p.version === '2026.12')).toBe(true)
    expect(parsed?.auditHistory.some((a) => a.targetRef === 'de_buyer_edge_routing@v1')).toBe(true)

    const html = renderToStaticMarkup(
      h(LiveComplianceRegistryReadback, {
        snapshot: parsed ?? {
          canWrite: false,
          activities: [],
          dataMap: [],
          subprocessors: [],
          retentionPolicies: [],
          policyVersions: [],
          auditHistory: [],
        },
        locale: 'en',
        country: 'DE',
      }),
    )
    expect(html).toContain('Cloudflare Edge')
    expect(html).toContain('DPA v2026.12')
    expect(html).toContain('de_buyer_edge_routing@v1')
    expect(html).toContain('Not connected')
    expect(hasRawUuidLeakage(html)).toBe(false)

    // /compliance-registry?jurisdiction=DE renders cleanly without dropping ISO country code
    const pageHtml = renderToStaticMarkup(await OpsComplianceRegistryPage({ searchParams: Promise.resolve({ jurisdiction: 'DE', state: 'loading' }) }))
    expect(pageHtml).toContain('data-compliance-registry-state="loading"')
    expect(hasRawUuidLeakage(pageHtml)).toBe(false)
  })

  it('blocks QA tenant-scoped sessions on GET /api/ops/compliance-registry and /compliance-registry', async () => {
    await signIn(STAFF_REVIEWER, 'reviewer@cn-real.test', 'REVIEWER', { qaTenantIds: [TENANT_A] })
    const res = await getCompliance(new Request(`${ORIGIN}/api/ops/compliance-registry`))
    expect(res.status).toBe(403)
    const pageHtml = renderToStaticMarkup(await OpsComplianceRegistryPage({}))
    expect(pageHtml).toContain('data-compliance-registry-state="forbidden"')
  })
})

describe('OPS:/notice-authority QA isolation, server filters, requested scopes, and redacted dual-reviewer audit trail', () => {
  it('blocks QA tenant-scoped sessions and keeps REVIEWER with legacy OPS_RISK display role read-only on /notice-authority', async () => {
    await signIn(STAFF_REVIEWER, 'reviewer@cn-real.test', 'OPS_RISK', { staffRole: 'REVIEWER' })
    const revPageHtml = renderToStaticMarkup(await OpsNoticeAuthorityPage({}))
    expect(revPageHtml).not.toContain('data-notice-intake')
    expect(revPageHtml).toContain('data-notice-readonly-banner="true"')

    await signIn(STAFF_REVIEWER, 'reviewer@cn-real.test', 'REVIEWER', { qaTenantIds: [TENANT_A] })
    const qaApiRes = await getNoticeSnapshot(new Request(`${ORIGIN}/api/ops/notice-authority/snapshot`))
    expect(qaApiRes.status).toBe(403)
    const qaPageHtml = renderToStaticMarkup(await OpsNoticeAuthorityPage({}))
    expect(qaPageHtml).toContain('data-notice-authority-state="forbidden"')
  })

  it('persists requestedDataScopes on intake, supports server category/keyword filters, links counter-notice by caseCode, and records redacted dual-reviewer + merchant-safe audit summaries', async () => {
    await signIn(STAFF_OPS, 'ops@cn-real.test', 'OPERATIONS')

    // Register 1 copyright notice on TENANT_A, 1 letter with requestedDataScopes on TENANT_A, and 1 letter without scopes on TENANT_B
    expect(
      (
        await postNoticeIntake(
          jsonPost('/api/ops/notice-authority/intake', {
            kind: 'notice',
            id: NOTICE_A,
            tenantId: TENANT_A,
            category: 'COPYRIGHT',
            targetUrl: 'https://alpha.example.test/products/luminaire-9',
            description: 'Copied catalog studio render',
            reporterEmail: 'ip@holder.example.test',
            reason: 'Verified postal copyright complaint',
          }),
        )
      ).status,
    ).toBe(200)

    expect(
      (
        await postNoticeIntake(
          jsonPost('/api/ops/notice-authority/intake', {
            kind: 'letter',
            id: LETTER_WITH_SCOPES,
            tenantId: TENANT_A,
            authority: 'Frankfurt Commercial Registry Court',
            jurisdiction: 'de',
            requestType: 'DATA_DISCLOSURE',
            receivedVia: 'POST',
            referenceNo: 'FCRC-2026-88',
            requestedDataScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
            summary: 'Court order requesting basic registration and order metadata',
            notificationProhibited: 'on',
            reason: 'Official sealed court order received',
          }),
        )
      ).status,
    ).toBe(200)

    expect(
      (
        await postNoticeIntake(
          jsonPost('/api/ops/notice-authority/intake', {
            kind: 'letter',
            id: LETTER_NO_SCOPES,
            tenantId: TENANT_B,
            authority: 'Malaysia Maritime Agency',
            jurisdiction: 'my',
            requestType: 'DATA_PRESERVATION',
            receivedVia: 'PORTAL',
            referenceNo: 'MMA-2026-19',
            summary: 'Preserve basic registration summary',
            reason: 'Portal preservation notice logged',
          }),
        )
      ).status,
    ).toBe(200)

    // Server-side category and keyword filtering
    const authOnlyRes = await getNoticeSnapshot(new Request(`${ORIGIN}/api/ops/notice-authority/snapshot?category=AUTHORITY&keyword=FCRC-2026-88`))
    expect(authOnlyRes.status).toBe(200)
    const authOnlyJson = (await authOnlyRes.json()) as {
      notices: unknown[]
      authorityLetters: { letterId: string; requestedDataScopes: string[] }[]
    }
    expect(authOnlyJson.notices).toHaveLength(0)
    expect(authOnlyJson.authorityLetters).toHaveLength(1)
    expect(authOnlyJson.authorityLetters[0]?.letterId).toBe(LETTER_WITH_SCOPES)
    expect(authOnlyJson.authorityLetters[0]?.requestedDataScopes).toEqual(['ACCOUNT_BASIC', 'ORDER_METADATA'])

    // Verify model-level verification works even when an older/unscoped letter has requestedDataScopes: []
    const fullBefore = parseNoticeAuthoritySnapshotPayload(await (await getNoticeSnapshot()).json(), { currentRole: 'OPERATIONS' })
    expect(fullBefore.ok).toBe(true)
    if (!fullBefore.ok) return
    const unscopedLetter = fullBefore.snapshot.authorityLetters.find((l) => l.rawLetterId === LETTER_NO_SCOPES)
    expect(unscopedLetter?.requestedDataScopes).toEqual([])
    const modelVerified = verifyAuthorityLetterSourceAndScope(fullBefore.snapshot, {
      letterId: unscopedLetter?.letterId ?? '',
      sourceAuthentic: true,
      jurisdictionValid: true,
      approvedMinimalScopes: ['ACCOUNT_BASIC'],
      verificationNote: 'Verified official portal submission',
      actorStaffId: STAFF_OPS,
      actorRole: 'OPERATIONS',
    })
    expect(modelVerified.ok).toBe(true)
    if (modelVerified.ok) {
      expect(modelVerified.snapshot.authorityLetters.find((l) => l.rawLetterId === LETTER_NO_SCOPES)?.status).toBe('verified_scope_approved')
    }

    // Drive real takedown + counter-notice + decision + authority verify + dual-review disclosure
    const createdNotice = fullBefore.snapshot.notices[0]
    if (!createdNotice?.rawNoticeId) throw new Error('expected persisted notice')

    expect(
      (
        await postNoticeMutate(
          jsonPost('/api/ops/notice-authority/mutations', {
            actionType: 'INFRINGEMENT_TAKEDOWN',
            noticeId: createdNotice.rawNoticeId,
            takedownSummary: 'Private claimant note by Alice Investigator',
            reason: 'Confirmed certificate match',
          }),
        )
      ).status,
    ).toBe(200)

    // Counter-notice model accepts caseCode as well as noticeId
    const afterTakedown = parseNoticeAuthoritySnapshotPayload(await (await getNoticeSnapshot()).json(), { currentRole: 'OPERATIONS' })
    if (!afterTakedown.ok) throw new Error('parse failed')
    const byCaseCode = submitCounterNotice(afterTakedown.snapshot, {
      originalNoticeId: createdNotice.caseCode,
      respondentStatementSummary: 'OEM license submitted by merchant',
      actorStaffId: STAFF_OPS,
      actorRole: 'OPERATIONS',
    })
    expect(byCaseCode.ok).toBe(true)

    // Verify LETTER_WITH_SCOPES and complete two-person disclosure
    expect(
      (
        await postNoticeMutate(
          jsonPost('/api/ops/notice-authority/mutations', {
            actionType: 'AUTHORITY_VERIFICATION',
            letterId: LETTER_WITH_SCOPES,
            sourceAuthentic: true,
            jurisdictionValid: true,
            approvedMinimalScopes: ['ACCOUNT_BASIC'],
            verificationNote: 'Verified court registry seal by phone',
          }),
        )
      ).status,
    ).toBe(200)

    const pendingDisc = await postNoticeMutate(
      jsonPost('/api/ops/notice-authority/mutations', {
        actionType: 'AUTHORITY_DISCLOSURE',
        letterId: LETTER_WITH_SCOPES,
        caseRegistrationNo: 'REG-DE-2026-771',
        permittedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: 'Prepared basic registration extract for court courier',
        reason: 'Valid German commercial court order',
        confidential: true,
        idempotencyKey: 'idem-cn-real-disclose-0001',
      }),
    )
    expect(pendingDisc.status).toBe(202)
    const { reviewId } = (await pendingDisc.json()) as { reviewId: string }

    await signIn(STAFF_ADMIN, 'admin@cn-real.test', 'PLATFORM_ADMIN')
    expect(
      (
        await postNoticeMutate(
          jsonPost('/api/ops/notice-authority/mutations', {
            actionType: 'AUTHORITY_DISCLOSURE_REVIEW',
            reviewId,
            reviewReason: 'Independently verified court docket and minimal scope',
          }),
        )
      ).status,
    ).toBe(200)

    const finalRaw = (await (await getNoticeSnapshot()).json()) as {
      authorityLetters: { letterId: string; registrationSummary: Record<string, unknown> | null }[]
      auditEntries: { actionType: string; caseRef: string; actorRef: string; reviewerRef: string | null; confidential: boolean; summary: string }[]
    }
    const finalLetter = finalRaw.authorityLetters.find((l) => l.letterId === LETTER_WITH_SCOPES)
    expect(finalLetter?.registrationSummary).toMatchObject({
      caseRegistrationNo: 'REG-DE-2026-771',
      permittedScopes: ['ACCOUNT_BASIC'],
      confidential: true,
    })
    // Raw staff UUIDs must not leak in registrationSummary or auditEntries actorRef/reviewerRef
    expect(hasRawUuidLeakage(JSON.stringify(finalLetter?.registrationSummary))).toBe(false)

    const discloseAudit = finalRaw.auditEntries.find((a) => a.actionType === 'AUTHORITY_DISCLOSURE')
    expect(discloseAudit?.caseRef).toBe('REG-DE-2026-771')
    expect(discloseAudit?.actorRef).toMatch(/^STF-/)
    expect(discloseAudit?.reviewerRef).toMatch(/^STF-/)
    expect(discloseAudit?.actorRef).not.toBe(discloseAudit?.reviewerRef)

    // Keyword filter also matches scrubbed NTC-* short ID
    const parsedFinal = parseNoticeAuthoritySnapshotPayload(finalRaw, { currentRole: 'PLATFORM_ADMIN' })
    expect(parsedFinal.ok).toBe(true)
    if (!parsedFinal.ok) return
    const scrubbedNoticeId = parsedFinal.snapshot.notices[0]?.noticeId ?? ''
    expect(scrubbedNoticeId).toMatch(/^NTC-/)
    const byShortIdRes = await getNoticeSnapshot(new Request(`${ORIGIN}/api/ops/notice-authority/snapshot?keyword=${encodeURIComponent(scrubbedNoticeId)}`))
    const byShortIdJson = (await byShortIdRes.json()) as { notices: { noticeId: string }[] }
    expect(byShortIdJson.notices).toHaveLength(1)

    // Merchant-visible audit row has a non-empty step summary and zero private staff text or confidential disclosures
    const csv = exportMerchantAuditCsv(parsedFinal.snapshot.auditEntries)
    expect(csv).toContain('Takedown decision recorded (no page change)')
    expect(csv).not.toContain('Alice Investigator')
    expect(csv).not.toContain('REG-DE-2026-771')
    expect(hasRawUuidLeakage(csv)).toBe(false)
  })
})
