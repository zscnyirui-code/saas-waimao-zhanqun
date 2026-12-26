// @vitest-environment happy-dom
// OPS-TENANT-DIRECTORY-SSR-LIVE: real-PGlite verification that GET /tenant-directory SSR HTML
// hydrates live tenant rows, wallet balances, and overview KPIs directly from PostgreSQL
// (matching GET /api/ops/tenants and GET /api/ops/tenants/overview) instead of rendering
// loading skeleton / "Not connected" placeholder state, while enforcing QA session tenant isolation
// and zero raw 36-char UUID leakage.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsSectionPage from '../src/app/[section]/page'
import { GET as getTenantsOverview } from '../src/app/api/ops/tenants/overview/route'
import { GET as getTenants } from '../src/app/api/ops/tenants/route'
import OpsTenantDirectoryPage from '../src/app/tenant-directory/page'
import { toShortEntityRef } from '../src/app/tenant-directory/tenant-directory-model'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-tenant-directory-ssr-live-test-secret-2026'
const ORIGIN = 'https://ops.residential-agent.com'
const ADMIN_STAFF_ID = 'e9100000-0000-4000-8000-000000000001'
const QA_REVIEWER_ID = 'e9100000-0000-4000-8000-000000000002'
const QA_SESSION_ID = 'f9100000-0000-4000-8000-000000000099'
const TENANT_ALPHA = 'a9100000-0000-4000-8000-000000000101'
const TENANT_BETA = 'b9100000-0000-4000-8000-000000000202'
const SITE_ALPHA = 'c9100000-0000-4000-8000-000000000301'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const { dbMock, jar, localeRef } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  jar: new Map<string, string>(),
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (destination: string) => {
    throw new Error(`NEXT_REDIRECT:${destination}`)
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let fixture: TestDb

async function setStaffCookie(opts?: { staffId?: string; email?: string; role?: OpsStaffRole; qaTenantIds?: readonly string[] }) {
  const now = Math.floor(Date.now() / 1000)
  const isQa = Boolean(opts?.qaTenantIds)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      {
        staffId: opts?.staffId ?? ADMIN_STAFF_ID,
        email: opts?.email ?? 'admin@ops-ssr.example',
        role: opts?.role ?? (isQa ? 'REVIEWER' : 'OPS_SUPER_ADMIN'),
        ...(isQa ? { staffRole: 'REVIEWER', sessionId: QA_SESSION_ID, qaTenantIds: opts?.qaTenantIds } : {}),
        mfaVerified: true,
        iat: now - 5,
        exp: isQa ? now + 600 : now + 3600,
      },
      SECRET,
    ),
  )
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-ssr-gate-password-not-prod')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa-reviewer@ops-ssr.example')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', TENANT_ALPHA)
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fixture.appDriver, 'ops'))

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'Seed SSR tenant directory test', true)", [ADMIN_STAFF_ID])
    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
         ($1, 'admin@ops-ssr.example', 'Ops SSR Admin', now()),
         ($2, 'qa-reviewer@ops-ssr.example', 'Ops QA Reviewer', now())`,
      [ADMIN_STAFF_ID, QA_REVIEWER_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'REVIEWER')`, [ADMIN_STAFF_ID, QA_REVIEWER_ID])

    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, site_status) VALUES
         ($1, 'selangor-pumps', 'Selangor Precision Pumps Sdn Bhd', '雪兰莪精密水泵', 'MY', 'lighting', '1.0', 'ACTIVE', 'SUBDOMAIN_ONLY'),
         ($2, 'penang-valves', 'Penang Marine Valves Pte Ltd', '槟城海事阀门', 'SG', 'lighting', '1.0', 'SUSPENDED', 'FROZEN')`,
      [TENANT_ALPHA, TENANT_BETA],
    )

    // Upgrade TENANT_ALPHA to T1 via real approved KYB case and attach primary domain + funded MYR wallet
    await tx.query(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1, 'APPROVED', 'MY', 'SSM-91001', 'Selangor Precision Pumps Sdn Bhd', 'Dato Lim', 'Shah Alam, Selangor', now(), now(), now())`,
      [TENANT_ALPHA],
    )
    await tx.query(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1`, [TENANT_ALPHA])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [SITE_ALPHA, TENANT_ALPHA])
    await tx.query(
      `INSERT INTO site_domain (tenant_id, site_id, hostname, is_primary, status, ownership_verified_at, activated_at)
       VALUES ($1, $2, 'pumps.selangor.example', true, 'ACTIVE', now(), now())`,
      [TENANT_ALPHA, SITE_ALPHA],
    )
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'MYR')`, [TENANT_ALPHA])
    await tx.query(
      `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
       VALUES ($1, 'MYR', 125500000, 'Initial verified credit grant for SSR parity test', $2, 'idem-ssr-grant-alpha-01')`,
      [TENANT_ALPHA, ADMIN_STAFF_ID],
    )

    // Seed pending queue items + today's failed workflow on TENANT_BETA so overview KPIs are non-zero and QA-scopable
    await tx.query(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at)
       VALUES ($1, 'IN_REVIEW', 'SG', 'UEN-91002', 'Penang Marine Valves Pte Ltd', 'Tan Kiat', 'Jurong East', now())`,
      [TENANT_BETA],
    )
    await tx.query(
      `INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key, status)
       VALUES ($1, 'SITE_FOOTER', 'TRADEMARK', 'https://penang-valves.example.test/item', 'Unauthorized valve catalog logo', 'footer-ssr-beta-0001', 'NEW')`,
      [TENANT_BETA],
    )
    await tx.query(
      `INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, trigger_info, error, budget_micros, started_at, finished_at)
       VALUES ($1, 'W2_SITE_BUILD', '1.0', 'FAILED', '{"trigger":"manual"}', 'UPSTREAM_TIMEOUT', 1000000, now(), now())`,
      [TENANT_BETA],
    )
  })

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_auth')
    await tx.query("SELECT set_config('app.user_id', $1, true)", [QA_REVIEWER_ID])
    await tx.query(
      `INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1, $2, 'OPS', sha256(convert_to('qa-ssr-session-token', 'UTF8')), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '2 hours')`,
      [QA_SESSION_ID, QA_REVIEWER_ID],
    )
  })
}, 180_000)

afterAll(async () => {
  await fixture?.close()
  vi.unstubAllEnvs()
  jar.clear()
})

describe('OPS-TENANT-DIRECTORY-SSR-LIVE · /tenant-directory SSR hydration from PostgreSQL', () => {
  it('hydrates real tenant rows, wallet balance, and overview KPIs on SSR matching /api/ops/tenants without loading/placeholder state or raw UUIDs', async () => {
    localeRef.value = 'en'
    await setStaffCookie()

    const [apiTenantsRes, apiOverviewRes] = await Promise.all([getTenants(new Request(`${ORIGIN}/api/ops/tenants`)), getTenantsOverview()])
    expect(apiTenantsRes.status).toBe(200)
    expect(apiOverviewRes.status).toBe(200)

    const apiTenantsJson = (await apiTenantsRes.json()) as { tenants: { tenantId: string; legalName: string }[] }
    const apiOverviewJson = (await apiOverviewRes.json()) as {
      overview: { totalTenants: number; pendingQueueCount: number; failedWorkflowsToday: number; externalTelemetryRate: null }
    }
    expect(apiTenantsJson.tenants).toHaveLength(2)
    expect(apiOverviewJson.overview).toEqual({
      totalTenants: 2,
      pendingQueueCount: 2,
      failedWorkflowsToday: 1,
      externalTelemetryRate: null,
    })

    const ssrElement = await OpsTenantDirectoryPage({})
    const ssrHtml = renderToStaticMarkup(ssrElement)

    // Must NOT render loading skeleton placeholder when DB has real tenants
    expect(ssrHtml).not.toContain('data-tenant-directory-state="loading"')
    expect(ssrHtml).toContain('data-tenant-directory-state="ready"')

    // Real tenant rows, short refs, domain, and wallet balance are present immediately in SSR HTML
    const shortAlpha = toShortEntityRef(TENANT_ALPHA, 'TNT')
    const shortBeta = toShortEntityRef(TENANT_BETA, 'TNT')
    expect(ssrHtml).toContain(shortAlpha)
    expect(ssrHtml).toContain('Selangor Precision Pumps Sdn Bhd')
    expect(ssrHtml).toContain('pumps.selangor.example')
    expect(ssrHtml).toContain('MYR 125.50')
    expect(ssrHtml).toContain(shortBeta)
    expect(ssrHtml).toContain('Penang Marine Valves Pte Ltd')

    // Zero raw 36-char UUIDs or staff emails leaked in SSR HTML
    expect(ssrHtml).not.toMatch(RAW_UUID_RE)
    expect(ssrHtml).not.toContain('admin@ops-ssr.example')

    // Hydrated DOM check: 3 connected KPIs show real counts (2, 2, 1), externalTelemetryRate stays honestly Not connected,
    // initial mount fires 0 duplicate fetch requests, and subsequent filter form submit queries /api/ops/tenants
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => getTenants(new Request(`${ORIGIN}${String(input)}`)))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await act(async () => {
        root.render(ssrElement)
      })

      expect(fetchSpy).not.toHaveBeenCalled()
      expect(host.querySelectorAll('[data-tenant-row]')).toHaveLength(2)
      expect(host.querySelector('[data-kpi-card="totalTenants"]')?.getAttribute('data-kpi-status')).toBe('connected')
      expect(host.querySelector('[data-kpi-card="totalTenants"] [data-kpi-value]')?.textContent).toBe('2')
      expect(host.querySelector('[data-kpi-card="pendingQueueCount"] [data-kpi-value]')?.textContent).toBe('2')
      expect(host.querySelector('[data-kpi-card="failedWorkflowsToday"] [data-kpi-value]')?.textContent).toBe('1')
      expect(host.querySelector('[data-kpi-card="externalTelemetryRate"]')?.getAttribute('data-kpi-status')).toBe('not_connected')

      const filterForm = host.querySelector<HTMLFormElement>('form[data-tenant-filter-form]')
      const qInput = host.querySelector<HTMLInputElement>('form[data-tenant-filter-form] input[name="q"]')
      if (!filterForm || !qInput) throw new Error('Expected tenant filter form and query input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(qInput, 'Selangor')
      await act(async () => {
        qInput.dispatchEvent(new Event('input', { bubbles: true }))
        qInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => {
        filterForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await vi.waitFor(() => expect(host.querySelectorAll('[data-tenant-row]')).toHaveLength(1))
      expect(fetchSpy).toHaveBeenCalledWith('/api/ops/tenants?q=Selangor', expect.anything())
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  }, 60_000)

  it('supports SSR searchParams filtering by TNT- short-ref, tier, and FROZEN site status', async () => {
    localeRef.value = 'en'
    await setStaffCookie()
    const shortAlpha = toShortEntityRef(TENANT_ALPHA, 'TNT')

    const alphaFilteredHtml = renderToStaticMarkup(
      await OpsTenantDirectoryPage({
        searchParams: Promise.resolve({ q: shortAlpha, tier: 'T1' }),
      }),
    )
    expect(alphaFilteredHtml).toContain('data-tenant-directory-state="ready"')
    expect(alphaFilteredHtml).toContain('Selangor Precision Pumps Sdn Bhd')
    expect(alphaFilteredHtml).not.toContain('Penang Marine Valves Pte Ltd')

    const frozenFilteredHtml = renderToStaticMarkup(
      await OpsTenantDirectoryPage({
        searchParams: Promise.resolve({ status: 'FROZEN' }),
      }),
    )
    expect(frozenFilteredHtml).toContain('data-tenant-directory-state="ready"')
    expect(frozenFilteredHtml).toContain('Penang Marine Valves Pte Ltd')
    expect(frozenFilteredHtml).not.toContain('Selangor Precision Pumps Sdn Bhd')
  }, 60_000)

  it('enforces QA read-only session tenant scoping across /tenant-directory SSR, /api/ops/tenants/overview, and /tenants section SSR', async () => {
    const prevNodeEnv = process.env.NODE_ENV
    vi.stubEnv('NODE_ENV', 'production')
    try {
      localeRef.value = 'en'
      await setStaffCookie({
        staffId: QA_REVIEWER_ID,
        email: 'qa-reviewer@ops-ssr.example',
        role: 'REVIEWER',
        qaTenantIds: [TENANT_ALPHA],
      })

      const overviewRes = await getTenantsOverview()
      expect(overviewRes.status).toBe(200)
      const overviewBody = (await overviewRes.json()) as {
        overview: { totalTenants: number; pendingQueueCount: number; failedWorkflowsToday: number; externalTelemetryRate: null }
      }
      expect(overviewBody.overview).toEqual({
        totalTenants: 1,
        pendingQueueCount: 0,
        failedWorkflowsToday: 0,
        externalTelemetryRate: null,
      })

      const qaDirectoryHtml = renderToStaticMarkup(await OpsTenantDirectoryPage({}))
      expect(qaDirectoryHtml).toContain('data-tenant-directory-state="ready"')
      expect(qaDirectoryHtml).toContain('Selangor Precision Pumps Sdn Bhd')
      expect(qaDirectoryHtml).toContain('MYR 125.50')
      expect(qaDirectoryHtml).not.toContain('Penang Marine Valves Pte Ltd')
      expect(qaDirectoryHtml).not.toMatch(RAW_UUID_RE)

      const qaSectionTenantsHtml = renderToStaticMarkup(
        await OpsSectionPage({
          params: Promise.resolve({ section: 'tenants' }),
          searchParams: Promise.resolve({}),
        }),
      )
      expect(qaSectionTenantsHtml).toContain('Selangor Precision Pumps Sdn Bhd')
      expect(qaSectionTenantsHtml).toContain('MYR 125.50')
      expect(qaSectionTenantsHtml).not.toContain('Penang Marine Valves Pte Ltd')
    } finally {
      vi.stubEnv('NODE_ENV', prevNodeEnv ?? 'test')
    }
  }, 60_000)
})
