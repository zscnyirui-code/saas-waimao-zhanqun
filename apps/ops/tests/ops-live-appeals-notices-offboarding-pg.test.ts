// Live PostgreSQL (PGlite) verification for /offboarding -> /tenant-offboard SSR, /appeals + /api/ops/appeals, and /notices + /api/ops/announcements.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { makeShortCode } from '../../admin/src/app/settings/verification/verification-model'
import AppealsPage from '../src/app/appeals/page'
import NoticesPage from '../src/app/notices/page'
import OffboardingPage from '../src/app/offboarding/page'
import OpsTenantOffboardPage from '../src/app/tenant-offboard/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-live-placeholders-pg-test-secret-2026'
const ORIGIN = 'https://ops.example.test'

const ADMIN_ID = 'b7100000-0000-4000-8000-000000000001'
const REVIEWER_ID = 'b7100000-0000-4000-8000-000000000002'
const OPS_STAFF_ID = 'b7100000-0000-4000-8000-000000000003'
const MERCHANT_ALPHA_ID = 'b7100000-0000-4000-8000-000000000011'
const MERCHANT_BETA_ID = 'b7100000-0000-4000-8000-000000000012'

const TENANT_ALPHA = 'a8100000-0000-4000-8000-000000000001'
const TENANT_BETA = 'a8100000-0000-4000-8000-000000000002'
const CLOSED_READY = 'a8100000-0000-4000-8000-000000000003'
const CLOSED_HELD = 'a8100000-0000-4000-8000-000000000004'

const STAFF_ACTION_WARN_ALPHA = 'c8100000-0000-4000-8000-000000000001'
const STAFF_ACTION_FREEZE_BETA = 'c8100000-0000-4000-8000-000000000002'
const ENFORCEMENT_ALPHA = 'd8100000-0000-4000-8000-000000000001'
const ENFORCEMENT_BETA = 'd8100000-0000-4000-8000-000000000002'
const SEEDED_ANNOUNCEMENT_ALL = 'e8100000-0000-4000-8000-000000000001'
const SEEDED_ANNOUNCEMENT_TENANTS = 'e8100000-0000-4000-8000-000000000002'
const QA_SESSION_ID = 'f8100000-0000-4000-8000-000000000001'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const { getOpsDbMock, jar, localeRef, redirectMock } = vi.hoisted(() => ({
  getOpsDbMock: vi.fn(),
  jar: new Map<string, string>(),
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  }),
}))

vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

async function signIn(options: { staffId: string; email: string; role: OpsStaffRole; sessionId?: string; qaTenantIds?: readonly string[] }) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId: options.staffId,
        email: options.email,
        role: options.role,
        mfaVerified: true,
        iat: now - 5,
        exp: now + (options.qaTenantIds ? 600 : 3600),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.qaTenantIds ? { staffRole: 'REVIEWER', qaTenantIds: options.qaTenantIds } : {}),
      },
      SECRET,
    ),
  )
}

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-gate-password-for-test-01')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@ops-live.example')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALPHA)
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${ADMIN_ID}';
    SET app.access_reason = 'seed live appeals notices offboarding test';

    INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
      ('${ADMIN_ID}', 'admin@ops-live.example', 'Platform Decider', now()),
      ('${REVIEWER_ID}', 'reviewer@ops-live.example', 'Independent Reviewer', now()),
      ('${OPS_STAFF_ID}', 'ops@ops-live.example', 'Operations Publisher', now()),
      ('${MERCHANT_ALPHA_ID}', 'owner@alpha-merchant.example', 'Alpha Owner', now()),
      ('${MERCHANT_BETA_ID}', 'owner@beta-merchant.example', 'Beta Owner', now());

    INSERT INTO staff_account (user_id, role) VALUES
      ('${ADMIN_ID}', 'PLATFORM_ADMIN'),
      ('${REVIEWER_ID}', 'REVIEWER'),
      ('${OPS_STAFF_ID}', 'OPERATIONS');

    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${TENANT_ALPHA}', 'alpha-lighting', 'Alpha Lighting Sdn Bhd', '阿尔法照明有限公司', 'MY', 'lighting', '1.0', 'ACTIVE'),
      ('${TENANT_BETA}', 'beta-machinery', 'Beta Machinery Pte Ltd', '贝塔机械有限公司', 'SG', 'lighting', '1.0', 'ACTIVE'),
      ('${CLOSED_READY}', 'closed-ready-export', 'Closed Ready Export Sdn Bhd', 'Closed Ready Export Sdn Bhd', 'MY', 'lighting', '1.0', 'CLOSED'),
      ('${CLOSED_HELD}', 'closed-held-export', 'Closed Held Export Pte Ltd', 'Closed Held Export Pte Ltd', 'SG', 'lighting', '1.0', 'CLOSED');

    INSERT INTO membership (tenant_id, user_id, role, status) VALUES
      ('${TENANT_ALPHA}', '${MERCHANT_ALPHA_ID}', 'OWNER', 'ACTIVE'),
      ('${TENANT_BETA}', '${MERCHANT_BETA_ID}', 'OWNER', 'ACTIVE');

    INSERT INTO official_request (tenant_id, authority, jurisdiction, request_type, reference_no, received_via, summary, status)
    VALUES ('${CLOSED_HELD}', 'MCMC Cyber Compliance', 'MY', 'DATA_PRESERVATION', 'LH-2026-9910', 'PORTAL', 'Preserve closed tenant records', 'RECEIVED');

    -- Enforcement 1: WARNING decided by ADMIN_ID on TENANT_ALPHA
    INSERT INTO staff_action (
      id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key
    ) VALUES (
      '${STAFF_ACTION_WARN_ALPHA}', '${ADMIN_ID}', '${TENANT_ALPHA}', 'ENFORCEMENT_WARNING', 'site', 'alpha-lighting.residential-agent.com',
      'Verified trademark policy warning', 'NORMAL', 'NONE', 'idem-seed-warn-alpha-0001'
    );
    INSERT INTO enforcement_action (
      id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by
    ) VALUES (
      '${ENFORCEMENT_ALPHA}', '${TENANT_ALPHA}', 'WARNING', 'TRADEMARK', '${STAFF_ACTION_WARN_ALPHA}',
      'Remove unauthorized distributor emblem within 48 hours.', '${ADMIN_ID}'
    );

    -- Enforcement 2: SITE_FREEZE requested by ADMIN_ID, second-person approved by OPS_STAFF_ID on TENANT_BETA
    INSERT INTO staff_action (
      id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key
    ) VALUES (
      '${STAFF_ACTION_FREEZE_BETA}', '${ADMIN_ID}', '${TENANT_BETA}', 'SITE_FREEZE', 'tenant', '${TENANT_BETA}',
      'Counterfeit export complaint pending review', 'HIGH', 'SECOND_PERSON', 'idem-seed-freeze-beta-0002'
    );

    SET app.staff_id = '${OPS_STAFF_ID}';
    UPDATE staff_action
       SET status = 'EFFECTIVE', reviewed_by = '${OPS_STAFF_ID}', review_note = 'Confirmed counterfeit evidence'
     WHERE id = '${STAFF_ACTION_FREEZE_BETA}';
    SET app.staff_action_id = '${STAFF_ACTION_FREEZE_BETA}';
    UPDATE tenant SET site_status = 'FROZEN' WHERE id = '${TENANT_BETA}';
    RESET app.staff_action_id;

    SET app.staff_id = '${ADMIN_ID}';
    INSERT INTO enforcement_action (
      id, tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by
    ) VALUES (
      '${ENFORCEMENT_BETA}', '${TENANT_BETA}', 'SITE_FREEZE', 'COUNTERFEIT', '${STAFF_ACTION_FREEZE_BETA}',
      'Storefront frozen pending authorization verification.', '${ADMIN_ID}'
    );

    -- Merchant appeals submitted under app_user RLS
    SET ROLE app_user;
    SET app.tenant_id = '${TENANT_ALPHA}';
    SET app.user_id = '${MERCHANT_ALPHA_ID}';
    UPDATE enforcement_action
       SET appeal_text = 'Authorized distributor certificate uploaded for independent review.',
           appeal_submitted_by = '${MERCHANT_ALPHA_ID}'
     WHERE id = '${ENFORCEMENT_ALPHA}';

    SET app.tenant_id = '${TENANT_BETA}';
    SET app.user_id = '${MERCHANT_BETA_ID}';
    UPDATE enforcement_action
       SET appeal_text = 'Customs export license and OEM contract attached to overturn site freeze.',
           appeal_submitted_by = '${MERCHANT_BETA_ID}'
     WHERE id = '${ENFORCEMENT_BETA}';

    -- Seed one ALL announcement and one TENANTS announcement (for TENANT_BETA)
    SET ROLE app_platform;
    SET app.staff_id = '${ADMIN_ID}';
    SET app.access_reason = 'seed initial platform announcements';

    INSERT INTO announcement (id, title, body, audience, created_by)
    VALUES (
      '${SEEDED_ANNOUNCEMENT_ALL}',
      '{"zh-CN":"边缘网关例行维护通知","en":"Scheduled Edge Gateway Maintenance"}',
      '{"zh-CN":"吉隆坡与新加坡边缘节点将于凌晨完成证书平滑轮换。","en":"Kuala Lumpur and Singapore edge gateways will rotate TLS certificates seamlessly."}',
      'ALL',
      '${ADMIN_ID}'
    );
    UPDATE announcement SET status = 'PUBLISHED', published_by = '${ADMIN_ID}' WHERE id = '${SEEDED_ANNOUNCEMENT_ALL}';

    INSERT INTO announcement (id, title, body, audience, target_tenant_ids, created_by)
    VALUES (
      '${SEEDED_ANNOUNCEMENT_TENANTS}',
      '{"zh-CN":"指定商户专线迁移通知","en":"Targeted Merchant Route Migration"}',
      '{"zh-CN":"仅针对指定机械行业租户的跨境回源线路升级说明。","en":"Dedicated route upgrade notice scoped only to targeted machinery tenants."}',
      'TENANTS',
      ARRAY['${TENANT_BETA}'::uuid],
      '${ADMIN_ID}'
    );
    UPDATE announcement SET status = 'PUBLISHED', published_by = '${ADMIN_ID}' WHERE id = '${SEEDED_ANNOUNCEMENT_TENANTS}';

    -- Seed QA session for REVIEWER_ID
    SET ROLE app_auth;
    SET app.user_id = '${REVIEWER_ID}';
    INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
    VALUES ('${QA_SESSION_ID}', '${REVIEWER_ID}', 'OPS', sha256(convert_to('qa-live-placeholders-token', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '2 hours');

    RESET app.tenant_id;
    RESET app.user_id;
    RESET app.staff_id;
    RESET app.access_reason;
    RESET ROLE;
  `)
}, 180_000)

beforeEach(() => {
  jar.clear()
  redirectMock.mockClear()
  localeRef.value = 'en'
})

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS live placeholders replacement against PostgreSQL', () => {
  it('1. /offboarding redirects to /tenant-offboard and /tenant-offboard SSR renders live PostgreSQL workflows & retention policies with zero placeholder or loading skeleton', async () => {
    expect(() => OffboardingPage()).toThrow('NEXT_REDIRECT:/tenant-offboard')

    await signIn({ staffId: ADMIN_ID, email: 'admin@ops-live.example', role: 'OPS_SUPER_ADMIN' })
    const el = await OpsTenantOffboardPage({})
    const html = renderToStaticMarkup(el)

    expect(html).not.toContain('not part of this launch')
    expect(html).not.toContain('data-tenant-offboard-workbench="loading"')
    expect(html).toContain('data-tenant-offboard-workbench="ready"')
    expect(html).toContain('Closed Ready Export Sdn Bhd')
    expect(html).toContain('Closed Held Export Pte Ltd')
    expect(html).toContain('LH-2026-9910')
    expect(html).not.toMatch(RAW_UUID_RE)
  })

  it('2. /appeals SSR + GET/POST /api/ops/appeals enforce qaTenantIds scoping, independent reviewer (409), QA read-only (403), short refs, and persist UPHELD/OVERTURNED + APPEAL_DECISION staff_action', async () => {
    // Unauthenticated SSR redirects to login
    await expect(AppealsPage()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fappeals')

    // QA session scoped to TENANT_ALPHA sees only TENANT_ALPHA on SSR and API, zero placeholder copy, zero raw UUIDs
    await signIn({
      staffId: REVIEWER_ID,
      email: 'reviewer@ops-live.example',
      role: 'OPS_READONLY',
      sessionId: QA_SESSION_ID,
      qaTenantIds: [TENANT_ALPHA],
    })

    const qaSsrHtml = renderToStaticMarkup(await AppealsPage())
    expect(qaSsrHtml).toContain('data-ops-extended-section="appeals"')
    expect(qaSsrHtml).toContain('href="/"')
    expect(qaSsrHtml).not.toContain('not configured on this page')
    expect(qaSsrHtml).toContain('Alpha Lighting')
    expect(qaSsrHtml).not.toContain('Beta Machinery')
    expect(qaSsrHtml).not.toMatch(RAW_UUID_RE)

    const appealsApiMod = await import('../src/app/api/ops/appeals/route')
    jar.clear()
    const unauthGet = await appealsApiMod.GET()
    expect(unauthGet.status).toBe(401)

    await signIn({
      staffId: REVIEWER_ID,
      email: 'reviewer@ops-live.example',
      role: 'OPS_READONLY',
      sessionId: QA_SESSION_ID,
      qaTenantIds: [TENANT_ALPHA],
    })

    const qaGetRes = await appealsApiMod.GET()
    expect(qaGetRes.status).toBe(200)
    const qaGetText = await qaGetRes.text()
    expect(qaGetText).not.toMatch(RAW_UUID_RE)
    const qaGetJson = JSON.parse(qaGetText) as {
      canDecide: boolean
      appeals: readonly { actionRef: string; tenantRef: string; tenantName: string; kind: string; outcome: string | null }[]
    }
    expect(qaGetJson.canDecide).toBe(false)
    expect(qaGetJson.appeals).toHaveLength(1)
    expect(qaGetJson.appeals[0]?.tenantName).toContain('Alpha Lighting')
    expect(qaGetJson.appeals[0]?.actionRef).toMatch(/^ENF-[0-9A-F]{8}$/)
    expect(qaGetJson.appeals[0]?.tenantRef).toBe(makeShortCode(TENANT_ALPHA, 'TNT'))
    const alphaShortRef = qaGetJson.appeals[0]?.actionRef as string

    // QA write blocked with 403
    const qaPostRes = await appealsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/appeals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          actionRef: alphaShortRef,
          outcome: 'UPHELD',
          decisionNote: 'QA session attempting appeal decision write',
          idempotencyKey: 'idem-appeal-qa-blocked-0001',
        }),
      }),
    )
    expect(qaPostRes.status).toBe(403)

    // Original decider (ADMIN_ID) sees self-review guard on SSR and receives 409 conflict on POST
    await signIn({ staffId: ADMIN_ID, email: 'admin@ops-live.example', role: 'OPS_SUPER_ADMIN' })
    const adminGetRes = await appealsApiMod.GET()
    const adminGetJson = (await adminGetRes.json()) as {
      appeals: readonly { actionRef: string; tenantName: string; kind: string; isSelfDecider: boolean }[]
    }
    expect(adminGetJson.appeals).toHaveLength(2)
    const betaShortRef = adminGetJson.appeals.find((a) => a.kind === 'SITE_FREEZE')?.actionRef as string
    expect(betaShortRef).toMatch(/^ENF-[0-9A-F]{8}$/)

    const adminSsrHtml = renderToStaticMarkup(await AppealsPage())
    expect(adminSsrHtml).not.toContain('not configured on this page')
    expect(adminSsrHtml).toContain('data-appeal-self-review-blocked="true"')
    expect(adminSsrHtml).not.toMatch(RAW_UUID_RE)

    const selfReviewRes = await appealsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/appeals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          actionRef: alphaShortRef,
          outcome: 'UPHELD',
          decisionNote: 'Original decider attempting to uphold own warning',
          idempotencyKey: 'idem-appeal-self-review-0002',
        }),
      }),
    )
    expect(selfReviewRes.status).toBe(409)
    const selfReviewBody = (await selfReviewRes.json()) as { detail?: string }
    expect(selfReviewBody.detail).toBe('independent_reviewer_required')

    // Independent reviewer (REVIEWER_ID, non-QA session) upholds Alpha WARNING and overturns Beta SITE_FREEZE
    await signIn({ staffId: REVIEWER_ID, email: 'reviewer@ops-live.example', role: 'OPS_READONLY' })
    localeRef.value = 'zh-CN'
    const reviewerZhHtml = renderToStaticMarkup(await AppealsPage())
    expect(reviewerZhHtml).not.toContain('尚未配置申诉裁决功能')
    expect(reviewerZhHtml).toContain('data-ops-extended-section="appeals"')
    expect(reviewerZhHtml).not.toMatch(RAW_UUID_RE)

    const upholdRes = await appealsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/appeals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          actionRef: alphaShortRef,
          outcome: 'UPHELD',
          decisionNote: 'Distributor letter lacked upstream trademark authorization seal.',
          idempotencyKey: 'idem-appeal-uphold-alpha-0003',
        }),
      }),
    )
    expect(upholdRes.status).toBe(200)
    const upholdText = await upholdRes.text()
    expect(upholdText).not.toMatch(RAW_UUID_RE)

    const overturnRes = await appealsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/appeals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          actionRef: betaShortRef,
          outcome: 'OVERTURNED',
          decisionNote: 'Verified authentic OEM export license; overturning site freeze immediately.',
          idempotencyKey: 'idem-appeal-overturn-beta-0004',
        }),
      }),
    )
    expect(overturnRes.status).toBe(200)
    const overturnText = await overturnRes.text()
    expect(overturnText).not.toMatch(RAW_UUID_RE)

    // Verify PostgreSQL state: enforcement_action rows, tenant site_status restored to SUBDOMAIN_ONLY, and APPEAL_DECISION staff_action rows
    const opsDb = createEntryDb(tdb.appDriver, 'ops')
    await opsDb.asPlatform({ staffId: ADMIN_ID, reason: 'verify persisted appeal adjudication rows' }, async (tx) => {
      const verifyDb = await tx.query<{
        id: string
        status: string
        appeal_outcome: string | null
        appeal_reviewed_by: string | null
      }>(`SELECT id::text AS id, status, appeal_outcome, appeal_reviewed_by::text AS appeal_reviewed_by FROM enforcement_action ORDER BY id`)
      const alphaRow = verifyDb.rows.find((r) => r.id === ENFORCEMENT_ALPHA)
      const betaRow = verifyDb.rows.find((r) => r.id === ENFORCEMENT_BETA)
      expect(alphaRow?.appeal_outcome).toBe('UPHELD')
      expect(alphaRow?.status).toBe('ACTIVE')
      expect(alphaRow?.appeal_reviewed_by).toBe(REVIEWER_ID)
      expect(betaRow?.appeal_outcome).toBe('OVERTURNED')
      expect(betaRow?.status).toBe('OVERTURNED')
      expect(betaRow?.appeal_reviewed_by).toBe(REVIEWER_ID)

      const betaTenant = await tx.query<{ site_status: string }>(`SELECT site_status FROM tenant WHERE id = $1::uuid`, [TENANT_BETA])
      expect(betaTenant.rows[0]?.site_status).toBe('SUBDOMAIN_ONLY')

      const staffActions = await tx.query<{ action_type: string; status: string; target_ref: string }>(
        `SELECT action_type, status, target_ref FROM staff_action WHERE action_type = 'APPEAL_DECISION' ORDER BY target_ref`,
      )
      expect(staffActions.rows).toEqual([
        { action_type: 'APPEAL_DECISION', status: 'EFFECTIVE', target_ref: ENFORCEMENT_ALPHA },
        { action_type: 'APPEAL_DECISION', status: 'EFFECTIVE', target_ref: ENFORCEMENT_BETA },
      ])
    })
  })

  it('3. /notices SSR + GET/POST /api/ops/announcements & /api/ops/notices enforce requireOpsSession, reject raw UUID leaks (400), block QA writes (403), and persist bilingual ALL/SEGMENT announcements + ANNOUNCEMENT_PUBLISH staff_action', async () => {
    // Unauthenticated SSR redirects to login; API returns 401
    await expect(async () => NoticesPage()).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fnotices')

    const announcementsApiMod = await import('../src/app/api/ops/announcements/route')
    const noticesApiMod = await import('../src/app/api/ops/notices/route')
    const unauthGet = await announcementsApiMod.GET()
    expect(unauthGet.status).toBe(401)

    // QA session: read sees ALL/SEGMENT only (not TENANTS-targeted notice for TENANT_BETA), zero raw UUIDs; write returns 403
    await signIn({
      staffId: REVIEWER_ID,
      email: 'reviewer@ops-live.example',
      role: 'OPS_READONLY',
      sessionId: QA_SESSION_ID,
      qaTenantIds: [TENANT_ALPHA],
    })

    const qaListRes = await announcementsApiMod.GET()
    expect(qaListRes.status).toBe(200)
    const qaListText = await qaListRes.text()
    expect(qaListText).not.toMatch(RAW_UUID_RE)
    const qaListJson = JSON.parse(qaListText) as {
      canPublish: boolean
      announcements: readonly { announcementRef: string; audience: string; title: { en?: string; 'zh-CN'?: string } }[]
    }
    expect(qaListJson.canPublish).toBe(false)
    expect(qaListJson.announcements.some((a) => a.title.en === 'Scheduled Edge Gateway Maintenance')).toBe(true)
    expect(qaListJson.announcements.some((a) => a.audience === 'TENANTS')).toBe(false)

    const qaWriteRes = await announcementsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          titleZh: '测试会话越权发布',
          titleEn: 'QA Session Unauthorized Publish',
          bodyZh: '受限测试会话不应允许写入站内公告。',
          bodyEn: 'Restricted QA sessions must not publish announcements.',
          audience: 'ALL',
          reason: 'QA session write attempt',
          idempotencyKey: 'idem-ann-qa-blocked-0001',
        }),
      }),
    )
    expect(qaWriteRes.status).toBe(403)

    // Authorized PLATFORM_ADMIN: raw UUID in title/body rejected with 400
    await signIn({ staffId: ADMIN_ID, email: 'admin@ops-live.example', role: 'OPS_SUPER_ADMIN' })
    const uuidLeakRes = await announcementsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          titleZh: '内部节点升级通知',
          titleEn: 'Node Upgrade Advisory',
          bodyZh: `关联内部节点 ${TENANT_ALPHA} 的证书升级。`,
          bodyEn: 'Certificate rotation notice for merchants.',
          audience: 'ALL',
          reason: 'Attempt publish with raw UUID in body',
          idempotencyKey: 'idem-ann-uuid-leak-0002',
        }),
      }),
    )
    expect(uuidLeakRes.status).toBe(400)

    // Valid ALL announcement via /api/ops/announcements
    const publishAllRes = await announcementsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          titleZh: '跨境结算网关窗口升级公告',
          titleEn: 'Cross-Border Settlement Gateway Upgrade',
          bodyZh: '本周日凌晨两点至三点完成收单对账通道平滑升级，独立站下单不受影响。',
          bodyEn: 'Settlement reconciliation channels will upgrade smoothly on Sunday 02:00-03:00 UTC+8 with zero checkout impact.',
          audience: 'ALL',
          reason: 'Notify all merchants of Sunday settlement gateway maintenance',
          idempotencyKey: 'idem-ann-publish-all-0003',
        }),
      }),
    )
    expect(publishAllRes.status).toBe(201)
    const publishAllText = await publishAllRes.text()
    expect(publishAllText).not.toMatch(RAW_UUID_RE)
    const publishAllJson = JSON.parse(publishAllText) as { announcement: { announcementRef: string; status: string } }
    expect(publishAllJson.announcement.announcementRef).toMatch(/^ANN-[0-9A-F]{8}$/)
    expect(publishAllJson.announcement.status).toBe('PUBLISHED')

    // Valid SEGMENT announcement via /api/ops/notices alias
    const publishSegRes = await noticesApiMod.POST(
      new Request(`${ORIGIN}/api/ops/notices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          titleZh: '马新照明行业出口合规模板更新',
          titleEn: 'MY & SG Lighting Export Compliance Template Update',
          bodyZh: '针对马来西亚与新加坡照明类商户的产品能效标签披露模板已上线。',
          bodyEn: 'Updated energy-efficiency label disclosure templates are now live for lighting merchants in MY and SG.',
          audience: 'SEGMENT',
          targetIndustries: ['lighting'],
          targetCountries: ['MY', 'SG'],
          reason: 'Publish regional lighting compliance template notice',
          idempotencyKey: 'idem-ann-publish-seg-0004',
        }),
      }),
    )
    expect(publishSegRes.status).toBe(201)
    const publishSegText = await publishSegRes.text()
    expect(publishSegText).not.toMatch(RAW_UUID_RE)

    // SSR /notices renders newly published announcements in both en and zh-CN with zero placeholder copy and zero raw UUIDs
    localeRef.value = 'en'
    const enHtml = renderToStaticMarkup(await NoticesPage())
    expect(enHtml).toContain('data-ops-extended-section="notices"')
    expect(enHtml).toContain('href="/"')
    expect(enHtml).not.toContain('Publishing platform announcements to merchants is not configured')
    expect(enHtml).toContain('Cross-Border Settlement Gateway Upgrade')
    expect(enHtml).toContain('MY &amp; SG Lighting Export Compliance Template Update')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
    expect(enHtml).not.toMatch(RAW_UUID_RE)

    localeRef.value = 'zh-CN'
    const zhHtml = renderToStaticMarkup(await NoticesPage())
    expect(zhHtml).toContain('data-ops-extended-section="notices"')
    expect(zhHtml).not.toContain('向商户发布平台公告的功能尚未配置')
    expect(zhHtml).toContain('跨境结算网关窗口升级公告')
    expect(zhHtml).toContain('马新照明行业出口合规模板更新')
    expect(zhHtml).not.toMatch(RAW_UUID_RE)

    // Withdraw published announcement and verify DB rows + staff_action audit rows
    const withdrawRes = await announcementsApiMod.POST(
      new Request(`${ORIGIN}/api/ops/announcements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          operation: 'withdraw',
          announcementRef: publishAllJson.announcement.announcementRef,
          reason: 'Maintenance completed ahead of schedule; withdrawing banner',
          idempotencyKey: 'idem-ann-withdraw-all-0005',
        }),
      }),
    )
    expect(withdrawRes.status).toBe(200)

    const opsDb = createEntryDb(tdb.appDriver, 'ops')
    await opsDb.asPlatform({ staffId: ADMIN_ID, reason: 'verify persisted announcement rows' }, async (tx) => {
      const dbAnnouncements = await tx.query<{ audience: string; status: string; title_en: string }>(
        `SELECT audience, status, title ->> 'en' AS title_en FROM announcement ORDER BY created_at ASC`,
      )
      expect(dbAnnouncements.rows).toEqual(
        expect.arrayContaining([
          { audience: 'ALL', status: 'WITHDRAWN', title_en: 'Cross-Border Settlement Gateway Upgrade' },
          { audience: 'SEGMENT', status: 'PUBLISHED', title_en: 'MY & SG Lighting Export Compliance Template Update' },
        ]),
      )

      const pubActions = await tx.query<{ action_type: string; status: string; tenant_id: string | null }>(
        `SELECT action_type, status, tenant_id::text AS tenant_id FROM staff_action WHERE action_type = 'ANNOUNCEMENT_PUBLISH'`,
      )
      expect(pubActions.rows).toHaveLength(3)
      for (const row of pubActions.rows) {
        expect(row.status).toBe('EFFECTIVE')
        expect(row.tenant_id).toBeNull()
      }
    })
  })
})
