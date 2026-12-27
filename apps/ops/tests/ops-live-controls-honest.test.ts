// @vitest-environment happy-dom
// I1 / I3: on the connected /tenants and /trust-safety screens a staff member is only offered controls that
// the server accepts from their role, and no form that reports success without writing anything.
// Real migrations and row-level security on PGlite; the real routes and the real page loader.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as resolveReport } from '../src/app/api/ops/reports/[reportId]/resolve/route'
import { POST as governTenant } from '../src/app/api/ops/tenants/[tenantId]/status/route'
import enOps from '../src/components/messages/en.json'
import zhOps from '../src/components/messages/zh-CN.json'
import { TrustSafetyWorkbench } from '../src/components/workbench/moderation-audit'
import { TenantsWorkbench } from '../src/components/workbench/overview-tenants'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-live-controls-test-secret-000001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const REPORT = uid(2)

const STAFF = {
  PLATFORM_ADMIN: { id: uid(21), opsRole: 'OPS_SUPER_ADMIN' },
  OPERATIONS: { id: uid(22), opsRole: 'OPS_RISK' },
  REVIEWER: { id: uid(23), opsRole: 'OPS_RISK' },
  SUPPORT: { id: uid(24), opsRole: 'OPS_SUPPORT' },
  FINANCE_OPS: { id: uid(25), opsRole: 'OPS_READONLY' },
} as const
type Role = keyof typeof STAFF
const email = (role: Role) => `${role.toLowerCase().replace('_', '-')}@platform.test`

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }))

let tdb: TestDb
let host: HTMLDivElement
let root: Root

beforeAll(async () => {
  tdb = await createTestDb({ engine: 'pglite' })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  const roles = Object.keys(STAFF) as Role[]
  await tdb.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${STAFF.PLATFORM_ADMIN.id}';
    SET app.access_reason = 'Seed live controls test';
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES
      ${roles.map((r) => `('${STAFF[r].id}', '${email(r)}', '${r}', now())`).join(',')};
    INSERT INTO staff_account(user_id, role) VALUES ${roles.map((r) => `('${STAFF[r].id}', '${r}')`).join(',')};
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'shop-a', 'Alpha Lamp Ltd', 'Alpha Lamp', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO abuse_report(id, tenant_id, source, category, target_url, description, dedupe_key, status)
      VALUES ('${REPORT}', '${TENANT}', 'SITE_FOOTER', 'FRAUD', 'https://shop-a.example/x', 'Reported', 'ops-live-controls', 'NEW');
    RESET app.staff_id; RESET app.access_reason; RESET ROLE;
  `)
}, 180_000)

beforeEach(() => {
  jar.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

async function signIn(role: Role) {
  const now = Math.floor(Date.now() / 1000)
  const staffRole = STAFF[role].opsRole as OpsStaffRole
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: STAFF[role].id, email: email(role), role: staffRole, mfaVerified: true, iat: now, exp: now + 600 }, SECRET),
  )
}

const post = (body: Record<string, unknown>) =>
  new Request(`${ORIGIN}/api/ops/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function renderSection(section: 'tenants' | 'trust-safety', locale: 'en' | 'zh-CN' = 'en') {
  const liveData = await loadOpsLiveSectionData(section)
  expect(liveData.connected).toBe(true)
  const wb = (locale === 'en' ? enOps : zhOps).workbench
  const Workbench = section === 'tenants' ? TenantsWorkbench : TrustSafetyWorkbench
  await act(async () => root.render(h(Workbench, { wb, locale, liveData })))
}

describe('/tenants: the emergency offline control follows the server role rule', () => {
  it.each(['SUPPORT', 'FINANCE_OPS'] as const)('%s is refused by the server and is not offered the button', async (role) => {
    await signIn(role)
    const res = await governTenant(post({ operation: 'EMERGENCY_OFFLINE', reason: 'phishing page reported', idempotencyKey: `probe-${role}` }), {
      params: Promise.resolve({ tenantId: TENANT }),
    })
    expect(res.status).toBe(403)
    await renderSection('tenants')
    expect(host.textContent).toContain('Alpha Lamp Ltd')
    expect(host.querySelector('[data-ops-emergency-tenant]')).toBeNull()
  })

  it.each(['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'] as const)('%s keeps the button', async (role) => {
    await signIn(role)
    await renderSection('tenants')
    expect(host.querySelector('[data-ops-emergency-tenant]')).not.toBeNull()
  })
})

describe('/trust-safety: connected screen', () => {
  const reportButtons = () =>
    (['takedown', 'requestSupplement', 'dismiss', 'escalate'] as const)
      .map((key) => enOps.workbench.trustSafety.actions[key])
      .map((label) => [...host.querySelectorAll('button')].find((b) => b.textContent === label))

  it('FINANCE_OPS is refused by the server and the report actions are disabled', async () => {
    await signIn('FINANCE_OPS')
    const res = await resolveReport(post({ nextStatus: 'IN_REVIEW', reason: 'taking over' }), { params: Promise.resolve({ reportId: REPORT }) })
    expect(res.status).toBe(403)
    await renderSection('trust-safety')
    const buttons = reportButtons()
    expect(buttons.every((b) => b?.disabled === true)).toBe(true)
  })

  it('SUPPORT, whom the server accepts, keeps the report actions', async () => {
    await signIn('SUPPORT')
    await renderSection('trust-safety')
    expect(reportButtons().every((b) => b?.disabled === false)).toBe(true)
  })

  it.each([
    ['en', 'Open the enforcement page'],
    ['zh-CN', '打开违规处置页'],
  ] as const)('%s: offers no enforcement form that records nothing, and links to the real enforcement page', async (locale, label) => {
    await signIn('OPERATIONS')
    await renderSection('trust-safety', locale)
    expect(host.querySelector('[data-enforcement-form]')).toBeNull()
    const link = host.querySelector('a[href="/enforcement"]')
    expect(link?.textContent).toBe(label)
  })
})
