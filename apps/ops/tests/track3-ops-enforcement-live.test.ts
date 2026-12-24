// OPS:/enforcement：真实举报与处置台账；警告、双人冻结、解除落库并审计；角色限制。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/enforcement/route'
import { POST as resolveReport } from '../src/app/api/ops/reports/[reportId]/resolve/route'
import EnforcementPage from '../src/app/enforcement/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-enforcement-live-test-secret-00001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f330000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const ADMIN = uid(21)
const SECOND = uid(22)
const SUPPORT = uid(23)
const REPORT = uid(101)

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

const rows = async <T>(sql: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows as T[]
  })

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asAdmin = () => signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')
const asSecond = () => signIn(SECOND, 'second@platform.test', 'OPERATIONS')
const asSupport = () => signIn(SUPPORT, 'support@platform.test', 'SUPPORT')

const json = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) })
const post = (body: unknown) => POST(json('/api/ops/enforcement', body))
const html = async () => renderToStaticMarkup(await EnforcementPage({ searchParams: Promise.resolve({}) }))

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${TENANT}', 'lamp', 'Real Lamp Co.', 'Real Lamp', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name) VALUES
      ('${ADMIN}', 'admin@platform.test', 'Admin One'), ('${SECOND}', 'second@platform.test', 'Ops Two'), ('${SUPPORT}', 'support@platform.test', 'Sup');
    INSERT INTO staff_account(user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${SECOND}', 'OPERATIONS'), ('${SUPPORT}', 'SUPPORT');
    SELECT set_config('app.staff_id', '${ADMIN}', false), set_config('app.access_reason', 'test fixture', false);
    INSERT INTO abuse_report(id, source, category, target_url, description)
    VALUES ('${REPORT}', 'STAFF', 'COUNTERFEIT', 'https://lamp.example/p/1', 'Copied brand on this lamp page');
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

const freeze = {
  operation: 'request_freeze',
  tenantId: TENANT,
  reportId: REPORT,
  policyCode: 'COUNTERFEIT',
  merchantNotice: 'Your site is frozen for selling counterfeit lamps.',
  reason: 'Repeated counterfeit listing',
  idempotencyKey: 'enforcement-freeze-0001',
}

describe('ops enforcement', () => {
  it('shows the stored report, binds it and issues a warning the reload shows', async () => {
    await asAdmin()
    const before = await html()
    expect(before).toContain('Copied brand on this lamp page')
    expect(before).toContain('There are no enforcement records.')

    const bound = await resolveReport(
      json(`/api/ops/reports/${REPORT}/resolve`, { nextStatus: 'IN_REVIEW', reason: 'Accepting report', assignTenantId: TENANT }),
      { params: Promise.resolve({ reportId: REPORT }) },
    )
    expect(bound.status).toBe(200)
    const warn = { ...freeze, operation: 'warn', idempotencyKey: 'enforcement-warn-00001' }
    expect((await post(warn)).status).toBe(200)
    expect((await post(warn)).status).toBe(200)
    expect(await rows('SELECT kind, decided_by, abuse_report_id FROM enforcement_action')).toEqual([
      { kind: 'WARNING', decided_by: ADMIN, abuse_report_id: REPORT },
    ])
    expect(await html()).toContain('data-enforcement-action="WARNING:ACTIVE"')
  })

  it('needs a second staff member to freeze the site, then lifting restores it', async () => {
    await asAdmin()
    expect((await post(freeze)).status).toBe(200)
    expect(await rows('SELECT site_status FROM tenant')).not.toEqual([{ site_status: 'FROZEN' }])
    const [pending] = await rows<{ id: string }>(`SELECT id FROM staff_action WHERE status = 'PENDING_REVIEW'`)
    const approve = { operation: 'approve', staffActionId: pending?.id, reason: 'Evidence checked' }
    expect((await post(approve)).status).toBe(403)

    await asSecond()
    expect((await post(approve)).status).toBe(200)
    expect(await rows('SELECT site_status FROM tenant')).toEqual([{ site_status: 'FROZEN' }])
    const out = await html()
    expect(out).toContain('data-enforcement-action="SITE_FREEZE:ACTIVE"')

    const [action] = await rows<{ id: string }>(`SELECT id FROM enforcement_action WHERE kind = 'SITE_FREEZE'`)
    const lift = { operation: 'lift', actionId: action?.id, reason: 'Listing removed', idempotencyKey: 'enforcement-lift-00001' }
    expect((await post(lift)).status).toBe(200)
    expect(await rows('SELECT site_status FROM tenant')).toEqual([{ site_status: 'SUBDOMAIN_ONLY' }])
    expect(await html()).toContain('data-enforcement-action="SITE_FREEZE:LIFTED"')

    const audit = await rows<{ action: string; actor_id: string }>(`SELECT action, actor_id FROM audit_log WHERE action LIKE 'enforcement.%'`)
    expect(audit.map((a) => a.action).sort()).toEqual([
      'enforcement.freeze_requested',
      'enforcement.lifted',
      'enforcement.site_frozen',
      'enforcement.warning_issued',
    ])
    expect(audit.find((a) => a.action === 'enforcement.site_frozen')?.actor_id).toBe(SECOND)
  })

  it('refuses sanctions from a support account and from anonymous callers', async () => {
    await asSupport()
    expect((await post({ ...freeze, operation: 'warn', idempotencyKey: 'enforcement-warn-00002' })).status).toBe(403)
    expect(await html()).not.toContain('data-enforcement-new')
    jar.clear()
    expect((await post(freeze)).status).toBe(401)
  })
})
