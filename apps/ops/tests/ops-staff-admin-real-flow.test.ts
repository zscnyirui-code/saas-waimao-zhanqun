// @vitest-environment happy-dom
// I1-08: a platform administrator adds a second staff member in Ops with a fresh authenticator code, the new person
// can sign in with the key shown once, and the account can be deactivated again. Real migrations and RLS on PGlite.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  authenticateOpsStaffWithTotpInDb,
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { POST } from '../src/app/api/ops/staff/members/route'
import { GET as directory } from '../src/app/api/ops/staff/route'
import enOps from '../src/components/messages/en.json'
import zhOps from '../src/components/messages/zh-CN.json'
import { StaffWorkbench } from '../src/components/workbench/platform-ops'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-staff-admin-test-secret-00000001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f8a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ADMIN = uid(1)
const OPS = uid(2)
const MERCHANT = uid(3)
const TENANT = uid(10)

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), redirect: vi.fn() }))

let tdb: TestDb
let adminKey = ''
let clock = Date.now()

const rows = <T>(text: string, role: 'app_platform' | 'app_auth' = 'app_platform') =>
  tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    return (await tx.query<T>(text)).rows as T[]
  })

/** A code the replay guard has not seen */
function freshCode() {
  clock += 60_000
  vi.setSystemTime(clock)
  return computeOpsStaffTotpCodeAt(adminKey, clock)
}

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asAdmin = () => signIn(ADMIN, 'boss@platform.test', 'OPS_SUPER_ADMIN' as OpsStaffRole)

async function post(body: Record<string, unknown>) {
  const request = new Request(`${ORIGIN}/api/ops/staff/members`, { method: 'POST', body: JSON.stringify(body) })
  // the DOM environment drops Origin from a constructed Request; a browser sends it
  Object.defineProperty(request, 'headers', { value: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }) })
  const res = await POST(request)
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}
const add = (patch: Record<string, unknown> = {}) =>
  post({
    action: 'add',
    email: 'Second@Platform.test',
    displayName: 'Second Person',
    role: 'OPERATIONS',
    reason: 'cover refunds',
    totpCode: freshCode(),
    ...patch,
  })

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  tdb = await createTestDb({ engine: 'pglite' })
  const db = createEntryDb(tdb.appDriver, 'ops')
  getOpsDbMock.mockResolvedValue(db)
  await tdb.admin.exec(`
    SET ROLE app_platform;
    SET app.staff_id = '${ADMIN}';
    SET app.access_reason = 'Seed staff admin test';
    INSERT INTO user_account(id, email, display_name, email_verified_at) VALUES
      ('${ADMIN}', 'boss@platform.test', 'Boss', now()), ('${OPS}', 'ops@platform.test', 'Ops', now()),
      ('${MERCHANT}', 'owner@shop.example', 'Owner', now());
    INSERT INTO staff_account(user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${OPS}', 'OPERATIONS');
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'shop-a', 'Alpha Ltd', 'Alpha', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO membership(tenant_id, user_id, role, status) VALUES ('${TENANT}', '${MERCHANT}', 'OWNER', 'ACTIVE');
    RESET app.staff_id; RESET app.access_reason; RESET ROLE;
  `)
  adminKey = generateOpsStaffTotpProvisioningBundle('boss@platform.test').base32Key
  await enrollOpsStaffTotpFactorInDb(db, { staffId: ADMIN, base32Key: adminKey })
}, 180_000)

beforeEach(() => {
  jar.clear()
})
afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
})

describe('/api/ops/staff/members', () => {
  let secondId = ''

  it('refuses everyone but a platform administrator, a wrong code, and a second account for oneself', async () => {
    await signIn(OPS, 'ops@platform.test', 'OPS_RISK' as OpsStaffRole)
    expect((await add()).status).toBe(403)

    await asAdmin()
    expect((await add({ totpCode: '000000' })).body.detailCode).toBe('TOTP_MISMATCH')
    expect((await add({ email: 'BOSS@platform.test' })).body.detailCode).toBe('STAFF_EXISTS')
    expect((await add({ email: 'boss+second@platform.test' })).body.detailCode).toBe('SAME_MAILBOX')
    expect((await add({ email: 'owner@shop.example' })).body.detailCode).toBe('MERCHANT_ACCOUNT')
    expect((await add({ role: 'OWNER' })).status).toBe(400)
    expect(await rows('SELECT 1 FROM staff_account WHERE NOT is_system')).toHaveLength(2)
  })

  it('adds the person, shows the key once, records it, and the new person can sign in', async () => {
    await asAdmin()
    const res = await add()
    expect(res.status).toBe(201)
    secondId = res.body.member.staffId
    const key = res.body.authenticator.key as string
    expect(res.body.authenticator.uri).toContain(key)

    const login = await authenticateOpsStaffWithTotpInDb(createEntryDb(tdb.appDriver, 'ops'), {
      email: 'second@platform.test',
      totpCode: computeOpsStaffTotpCodeAt(key, clock),
      now: clock,
    })
    expect(login.ok).toBe(true)

    expect(await rows(`SELECT actor_id::text AS actor, access_reason FROM audit_log WHERE action = 'staff_account.created'`)).toEqual([
      { actor: ADMIN, access_reason: 'cover refunds' },
    ])
    expect(JSON.stringify(await rows('SELECT * FROM audit_log'))).not.toContain(key)
    expect(await (await directory(new Request(`${ORIGIN}/api/ops/staff`))).text()).not.toContain(key)
    expect((await add()).body.detailCode).toBe('STAFF_EXISTS')
  })

  it('deactivates the person: no sign-in, sessions revoked, factor removed, history kept; never oneself', async () => {
    await asAdmin()
    const off = (targetStaffId: string) => post({ action: 'deactivate', targetStaffId, reason: 'left the company', totpCode: freshCode() })
    expect((await off(ADMIN)).status).toBe(403)
    expect((await off(secondId)).status).toBe(200)
    expect(await rows(`SELECT 1 FROM staff_account WHERE user_id = '${secondId}'`)).toEqual([])
    expect(await rows(`SELECT 1 FROM session WHERE user_id = '${secondId}' AND revoked_at IS NULL`, 'app_auth')).toEqual([])
    expect(await rows(`SELECT 1 FROM auth_factor WHERE user_id = '${secondId}'`, 'app_auth')).toEqual([])
    expect(await rows(`SELECT 1 FROM audit_log WHERE action = 'staff_account.deactivated' AND target_id = '${secondId}'`)).toHaveLength(1)
    expect((await off(secondId)).status).toBe(404)
    expect((await add()).status).toBe(201)
  })
})

describe('/staff screen', () => {
  async function render(locale: 'en' | 'zh-CN') {
    const liveData = await loadOpsLiveSectionData('staff')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    await act(async () => root.render(h(StaffWorkbench, { wb: (locale === 'en' ? enOps : zhOps).workbench, locale, liveData })))
    const html = host.innerHTML
    await act(async () => root.unmount())
    host.remove()
    return html
  }

  it('offers adding and deactivating to a platform administrator only', async () => {
    await asAdmin()
    expect(await render('en')).toContain('Add a staff member')
    expect(await render('zh-CN')).toContain('添加员工')
    await signIn(OPS, 'ops@platform.test', 'OPS_RISK' as OpsStaffRole)
    expect(await render('en')).not.toContain('data-staff-admin')
  })
})
