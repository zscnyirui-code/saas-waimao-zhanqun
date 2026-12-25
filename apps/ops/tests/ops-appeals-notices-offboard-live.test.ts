// OPS-APPEALS-NOTICES-OFFBOARD-LIVE: real PostgreSQL integration tests for /offboarding, /appeals + /api/ops/appeals, and /notices + /api/ops/announcements.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock, localeRef, redirectMock } = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  dbMock: vi.fn(),
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
  redirectMock: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))

vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  }),
}))
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => () => (localeRef.value === 'en' ? 'Skip to content' : '跳到正文'),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

import { POST as postAnnouncement } from '../src/app/api/ops/announcements/route'
import { POST as postAppealDecision } from '../src/app/api/ops/appeals/route'
import AppealsPage from '../src/app/appeals/page'
import NoticesPage from '../src/app/notices/page'
import OffboardingPage from '../src/app/offboarding/page'
import { loadOpsAppeals, toOpsAppealShortCode } from '../src/server/ops-appeals'

const ORIGIN = 'https://ops.example.test'
const TEST_SECRET = 'ops-appeals-notices-offboard-live-secret-2026'
const CJK_RE = /[\u4e00-\u9fff]/
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const ADMIN_ISSUER_ID = 'a9100000-0000-4000-8000-000000000001'
const OPS_REVIEWER_LEAD_ID = 'a9100000-0000-4000-8000-000000000002'
const READONLY_REVIEWER_ID = 'a9100000-0000-4000-8000-000000000003'
const MERCHANT_ALPHA_USER = 'a9100000-0000-4000-8000-000000000011'
const MERCHANT_BETA_USER = 'a9100000-0000-4000-8000-000000000012'
const TENANT_ALPHA = 'b9100000-0000-4000-8000-000000000101'
const TENANT_BETA = 'b9100000-0000-4000-8000-000000000202'
const SA_ALPHA = 'c9100000-0000-4000-8000-000000000301'
const SA_BETA = 'c9100000-0000-4000-8000-000000000302'
const ENF_ALPHA = 'd9100000-0000-4000-8000-000000000401'
const ENF_BETA = 'd9100000-0000-4000-8000-000000000402'
const QA_SESSION_ID = 'e9100000-0000-4000-8000-000000000999'

let fx: TestDb

async function signCookie(opts: { staffId: string; email: string; role: 'OPS_SUPER_ADMIN' | 'OPS_RISK' | 'REVIEWER'; qaTenantIds?: readonly string[] }) {
  const now = Math.floor(Date.now() / 1000)
  const isQa = Boolean(opts.qaTenantIds)
  const secret = resolveOpsSessionSecret() as string
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId: opts.staffId,
        email: opts.email,
        role: opts.role,
        ...(isQa ? { sessionId: QA_SESSION_ID, qaTenantIds: opts.qaTenantIds } : {}),
        mfaVerified: true,
        iat: now - 5,
        exp: isQa ? now + 600 : now + 3600,
      },
      secret,
    ),
  )
}

function jsonPostRequest(pathname: string, body: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('OPS_SESSION_SECRET', TEST_SECRET)
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa-reviewer@ops-live.example')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'ops-qa-gate-secret-2026')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALPHA)
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))

  await fx.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '00000000-0000-4000-8000-000000000000';
    SET app.access_reason = 'seed ops appeals and announcements live test';

    INSERT INTO user_account (id, email, display_name) VALUES
      ('${ADMIN_ISSUER_ID}', 'issuer@ops-live.example', 'Issuer Admin'),
      ('${OPS_REVIEWER_LEAD_ID}', 'lead@ops-live.example', 'Independent Ops Lead'),
      ('${READONLY_REVIEWER_ID}', 'qa-reviewer@ops-live.example', 'QA Reviewer'),
      ('${MERCHANT_ALPHA_USER}', 'owner@alpha-appeals.example', 'Alpha Owner'),
      ('${MERCHANT_BETA_USER}', 'owner@beta-appeals.example', 'Beta Owner');

    INSERT INTO staff_account (user_id, role) VALUES
      ('${ADMIN_ISSUER_ID}', 'PLATFORM_ADMIN'),
      ('${OPS_REVIEWER_LEAD_ID}', 'OPERATIONS'),
      ('${READONLY_REVIEWER_ID}', 'REVIEWER');

    SET app.staff_id = '${ADMIN_ISSUER_ID}';

    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${TENANT_ALPHA}', 'alpha-lamps', 'Alpha Lamps Sdn Bhd', 'Alpha Lamps', 'MY', 'lighting', '1.0', 'ACTIVE'),
      ('${TENANT_BETA}', 'beta-kettle', 'Beta Kettle Pte Ltd', 'Beta Kettle', 'SG', 'lighting', '1.0', 'ACTIVE');

    INSERT INTO membership (tenant_id, user_id, role, status) VALUES
      ('${TENANT_ALPHA}', '${MERCHANT_ALPHA_USER}', 'OWNER', 'ACTIVE'),
      ('${TENANT_BETA}', '${MERCHANT_BETA_USER}', 'OWNER', 'ACTIVE');

    INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
    VALUES
      ('${SA_ALPHA}', '${ADMIN_ISSUER_ID}', '${TENANT_ALPHA}', 'ENFORCEMENT_WARNING', 'site', 'alpha-lamps.site', 'Trademark notice', 'NORMAL', 'NONE', 'idem-sa-alpha-appeal-0001'),
      ('${SA_BETA}', '${ADMIN_ISSUER_ID}', '${TENANT_BETA}', 'ENFORCEMENT_WARNING', 'site', 'beta-kettle.site', 'Certification check', 'NORMAL', 'NONE', 'idem-sa-beta-appeal-0002');

    INSERT INTO enforcement_action (id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES
      ('${ENF_ALPHA}', '${TENANT_ALPHA}', 'WARNING', 'TRADEMARK', '${SA_ALPHA}', 'Upload distributor authorization.', '${ADMIN_ISSUER_ID}'),
      ('${ENF_BETA}', '${TENANT_BETA}', 'WARNING', 'TRADEMARK', '${SA_BETA}', 'Upload CB safety test report.', '${ADMIN_ISSUER_ID}');

    SET ROLE app_user;
    SET app.tenant_id = '${TENANT_ALPHA}';
    SET app.user_id = '${MERCHANT_ALPHA_USER}';
    UPDATE enforcement_action
       SET appeal_text = 'Official trademark authorization letter uploaded.',
           appeal_submitted_by = '${MERCHANT_ALPHA_USER}'
     WHERE id = '${ENF_ALPHA}';

    SET app.tenant_id = '${TENANT_BETA}';
    SET app.user_id = '${MERCHANT_BETA_USER}';
    UPDATE enforcement_action
       SET appeal_text = ' Accredited CB test certificate attached.',
           appeal_submitted_by = '${MERCHANT_BETA_USER}'
     WHERE id = '${ENF_BETA}';

    SET ROLE app_auth;
    SET app.user_id = '${READONLY_REVIEWER_ID}';
    INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
    VALUES ('${QA_SESSION_ID}', '${READONLY_REVIEWER_ID}', 'OPS', sha256(convert_to('qa-appeals-tok', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '2 hours');

    RESET app.tenant_id;
    RESET app.user_id;
    RESET app.staff_id;
    RESET app.access_reason;
    RESET ROLE;
  `)
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('OPS-APPEALS-NOTICES-OFFBOARD-LIVE · live PostgreSQL /offboarding, /appeals, and /notices', () => {
  it('1. redirects /offboarding to live /tenant-offboard and enforces requireOpsSession on /appeals and /notices', async () => {
    redirectMock.mockClear()
    expect(() => OffboardingPage()).toThrow('NEXT_REDIRECT:/tenant-offboard')

    jar.clear()
    redirectMock.mockClear()
    await expect(AppealsPage()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fappeals')
    await expect(NoticesPage()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fnotices')
  })

  it('2. /appeals enforces qaTenantIds isolation, hides adjudication controls from QA/read-only roles, blocks self-review, and persists independent decisions', async () => {
    localeRef.value = 'en'

    // (a) QA session scoped strictly to TENANT_ALPHA sees ONLY Alpha Lamps, zero Beta Kettle leak, zero raw UUIDs, zero decision form
    await signCookie({
      staffId: READONLY_REVIEWER_ID,
      email: 'qa-reviewer@ops-live.example',
      role: 'REVIEWER',
      qaTenantIds: [TENANT_ALPHA],
    })
    const qaAppeals = await loadOpsAppeals()
    expect(qaAppeals?.map((r) => r.tenant)).toEqual(['Alpha Lamps Sdn Bhd'])

    const qaHtml = renderToStaticMarkup(await AppealsPage())
    expect(qaHtml).toContain('Alpha Lamps Sdn Bhd')
    expect(qaHtml).not.toContain('Beta Kettle Pte Ltd')
    expect(qaHtml).toContain('qa-reviewer@ops-live.example')
    expect(qaHtml).not.toContain('data-appeal-decision-form')
    expect(qaHtml).not.toMatch(RAW_UUID_RE)
    expect(qaHtml).not.toMatch(CJK_RE)

    const qaWriteRes = await postAppealDecision(
      jsonPostRequest('/api/ops/appeals', {
        appealRef: toOpsAppealShortCode(ENF_ALPHA, 'ENF'),
        outcome: 'OVERTURNED',
        decisionNote: 'QA session must be blocked',
      }),
    )
    expect(qaWriteRes.status).toBe(403)

    // (b) Original decision maker (ADMIN_ISSUER_ID) cannot review their own enforcement (I2-06 independent reviewer guard)
    await signCookie({
      staffId: ADMIN_ISSUER_ID,
      email: 'issuer@ops-live.example',
      role: 'OPS_SUPER_ADMIN',
    })
    const issuerHtml = renderToStaticMarkup(await AppealsPage())
    expect(issuerHtml).toContain('data-appeal-independent-guard')
    expect(issuerHtml).not.toContain('data-appeal-decision-form')
    expect(issuerHtml).not.toMatch(RAW_UUID_RE)

    const selfReviewRes = await postAppealDecision(
      jsonPostRequest('/api/ops/appeals', {
        appealRef: toOpsAppealShortCode(ENF_ALPHA, 'ENF'),
        outcome: 'OVERTURNED',
        decisionNote: 'Trying to review my own enforcement action',
      }),
    )
    expect(selfReviewRes.status).toBe(403)
    expect((await selfReviewRes.json()).detail).toBe('independent_reviewer_required')

    // (c) Independent authorized operator (OPS_REVIEWER_LEAD_ID, OPERATIONS) sees adjudication form and persists OVERTURNED + staff_action
    await signCookie({
      staffId: OPS_REVIEWER_LEAD_ID,
      email: 'lead@ops-live.example',
      role: 'OPS_RISK',
    })
    const leadHtmlBefore = renderToStaticMarkup(await AppealsPage())
    expect(leadHtmlBefore).toContain('Alpha Lamps Sdn Bhd')
    expect(leadHtmlBefore).toContain('Beta Kettle Pte Ltd')
    expect(leadHtmlBefore).toContain(`data-appeal-decision-form="${toOpsAppealShortCode(ENF_ALPHA, 'ENF')}"`)
    expect(leadHtmlBefore).not.toMatch(RAW_UUID_RE)
    expect(leadHtmlBefore).not.toMatch(CJK_RE)

    const decideRes = await postAppealDecision(
      jsonPostRequest('/api/ops/appeals', {
        appealRef: toOpsAppealShortCode(ENF_ALPHA, 'ENF'),
        outcome: 'OVERTURNED',
        decisionNote: 'Verified official trademark distributor authorization certificate.',
      }),
    )
    expect(decideRes.status).toBe(200)
    const decideJson = (await decideRes.json()) as { ok: boolean; actionRef: string; appeal: { outcome: string; status: string } }
    expect(decideJson.ok).toBe(true)
    expect(decideJson.appeal.outcome).toBe('OVERTURNED')
    expect(decideJson.appeal.status).toBe('OVERTURNED')
    expect(decideJson.actionRef).toMatch(/^ACT-[0-9A-F]{8}$/)
    expect(JSON.stringify(decideJson)).not.toMatch(RAW_UUID_RE)

    // Reloading /appeals reflects persisted PostgreSQL state and staff_action audit trail exists
    const leadHtmlAfter = renderToStaticMarkup(await AppealsPage())
    expect(leadHtmlAfter).toContain('Overturned')
    expect(leadHtmlAfter).toContain('Verified official trademark distributor authorization certificate.')
    expect(leadHtmlAfter).not.toContain(`data-appeal-decision-form="${toOpsAppealShortCode(ENF_ALPHA, 'ENF')}"`)

    const auditCount = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM staff_action WHERE action_type = 'APPEAL_DECISION' AND staff_id = $1::uuid AND status = 'EFFECTIVE'`,
        [OPS_REVIEWER_LEAD_ID],
      )
      return Number(res.rows[0]?.cnt ?? '0')
    })
    expect(auditCount).toBe(1)
  })

  it('3. /notices lists & publishes announcements in PostgreSQL with staff_action audit trail, hides compose form for read-only/QA roles, and blocks raw UUIDs', async () => {
    localeRef.value = 'en'

    // Read-only REVIEWER sees empty state and zero publish form, and receives 403 on POST
    await signCookie({
      staffId: READONLY_REVIEWER_ID,
      email: 'qa-reviewer@ops-live.example',
      role: 'REVIEWER',
    })
    const readonlyNoticesHtml = renderToStaticMarkup(await NoticesPage())
    expect(readonlyNoticesHtml).toContain('qa-reviewer@ops-live.example')
    expect(readonlyNoticesHtml).not.toContain('data-notices-publish-form')
    expect(readonlyNoticesHtml).not.toMatch(CJK_RE)

    const readonlyPost = await postAnnouncement(
      jsonPostRequest('/api/ops/announcements', {
        titleEn: 'Unauthorized Notice',
        bodyEn: 'Should fail with 403.',
        audience: 'ALL',
      }),
    )
    expect(readonlyPost.status).toBe(403)

    // Authorized PLATFORM_ADMIN sees compose form, blocks raw UUID leaks, and publishes announcement + staff_action
    await signCookie({
      staffId: ADMIN_ISSUER_ID,
      email: 'issuer@ops-live.example',
      role: 'OPS_SUPER_ADMIN',
    })

    const uuidLeakPost = await postAnnouncement(
      jsonPostRequest('/api/ops/announcements', {
        titleEn: `Leak ${TENANT_ALPHA}`,
        bodyEn: 'Raw UUID must be rejected.',
        audience: 'ALL',
      }),
    )
    expect(uuidLeakPost.status).toBe(400)

    const pubRes = await postAnnouncement(
      jsonPostRequest('/api/ops/announcements', {
        titleEn: 'Scheduled Customs API Upgrade',
        titleZh: '海关接口升级维护通知',
        bodyEn: 'Zero-downtime customs tariff gateway upgrade on Sunday 02:00 UTC+8.',
        bodyZh: '周日凌晨 02:00（UTC+8）执行无感海关税率网关升级。',
        audience: 'ALL',
        reason: 'Notify all active merchants of Sunday UTC+8 customs gateway upgrade.',
      }),
    )
    expect(pubRes.status).toBe(201)
    const pubJson = (await pubRes.json()) as {
      ok: boolean
      actionRef: string
      announcement: { noticeRef: string; status: string; titleEn: string }
    }
    expect(pubJson.ok).toBe(true)
    expect(pubJson.announcement.noticeRef).toMatch(/^ANN-[0-9A-F]{8}$/)
    expect(pubJson.announcement.status).toBe('PUBLISHED')
    expect(JSON.stringify(pubJson)).not.toMatch(RAW_UUID_RE)

    const enHtml = renderToStaticMarkup(await NoticesPage())
    expect(enHtml).toContain('data-notices-publish-form="true"')
    expect(enHtml).toContain('Scheduled Customs API Upgrade')
    expect(enHtml).toContain(pubJson.announcement.noticeRef)
    expect(enHtml).not.toMatch(RAW_UUID_RE)
    expect(enHtml).not.toMatch(CJK_RE)

    localeRef.value = 'zh-CN'
    const zhHtml = renderToStaticMarkup(await NoticesPage())
    expect(zhHtml).toContain('海关接口升级维护通知')
    expect(zhHtml).not.toMatch(RAW_UUID_RE)

    const annAudit = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM staff_action WHERE action_type = 'ANNOUNCEMENT_PUBLISH' AND staff_id = $1::uuid AND status = 'EFFECTIVE'`,
        [ADMIN_ISSUER_ID],
      )
      return Number(res.rows[0]?.cnt ?? '0')
    })
    expect(annAudit).toBe(1)
  })
})
