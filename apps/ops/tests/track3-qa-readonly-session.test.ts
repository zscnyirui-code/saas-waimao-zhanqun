import { randomBytes } from 'node:crypto'
import { ACCESS_GATE_COOKIE, accessGate } from '@platform/access-gate'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { GET as audit } from '../src/app/api/ops/audit/route'
import { POST as decision } from '../src/app/api/ops/kyb/cases/[caseId]/decision/route'
import { GET as session } from '../src/app/api/ops/session/route'
import { GET as tenants } from '../src/app/api/ops/tenants/route'
import { DELETE, POST } from '../src/app/login/qa-session/route'
import { OPS_SESSION_COOKIE, verifyOpsSession } from '../src/server/staff-session'

const origin = 'https://ops.residential-agent.com'
const qaEmail = 'qa-reviewer@example.test'
const qaStaff = 'e1000000-0000-4000-8000-000000000501'
const adminEmail = 'qa-admin@example.test'
const adminStaff = 'e1000000-0000-4000-8000-000000000502'
const noFactorEmail = 'qa-no-factor@example.test'
const noFactorStaff = 'e1000000-0000-4000-8000-000000000503'
const tenant = 'a1000000-0000-4000-8000-000000000501'
const unrelatedTenant = 'a1000000-0000-4000-8000-000000000502'
const { dbMock, jar } = vi.hoisted(() => ({ dbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (key: string) => (jar.has(key) ? { name: key, value: jar.get(key) } : undefined) }) }))

const password = randomBytes(20).toString('hex')
const signingKey = randomBytes(32).toString('hex')
const qaBundle = generateOpsStaffTotpProvisioningBundle(qaEmail)
const adminBundle = generateOpsStaffTotpProvisioningBundle(adminEmail)
let fixture: TestDb
let gateCookie = ''
const restore = () => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', qaEmail)
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', tenant)
  vi.stubEnv('ACCESS_GATE_PASSWORD', password)
  vi.stubEnv('OPS_SESSION_SECRET', signingKey)
}
beforeAll(async () => {
  restore()
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const db = createEntryDb(fixture.appDriver, 'ops')
  dbMock.mockResolvedValue(db)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'QA Reader',now()),($3,$4,'QA Admin',now()),($5,$6,'QA Missing Factor',now())",
      [qaStaff, qaEmail, adminStaff, adminEmail, noFactorStaff, noFactorEmail],
    )
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'REVIEWER'),($2,'PLATFORM_ADMIN'),($3,'REVIEWER')", [qaStaff, adminStaff, noFactorStaff])
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'qa-session-alpha','QA Session Alpha','QA Session Alpha','MY','lighting','1.0','ACTIVE'),($2,'qa-session-unrelated','QA Session Alpha Unrelated','QA Session Alpha Unrelated','MY','lighting','1.0','ACTIVE')",
      [tenant, unrelatedTenant],
    )
  })
  await enrollOpsStaffTotpFactorInDb(db, { staffId: qaStaff, base32Key: qaBundle.base32Key })
  await enrollOpsStaffTotpFactorInDb(db, { staffId: adminStaff, base32Key: adminBundle.base32Key })
  await db.asPlatform({ staffId: qaStaff, reason: 'Seed controlled QA audit marker' }, (tx) =>
    tx.query(
      "INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,request_id) VALUES ($1,'STAFF',$2,'qa.session.marker','tenant',$1,'qa-session-marker')",
      [tenant, qaStaff],
    ),
  )
  const form = new URLSearchParams({ password, next: '/login' })
  const passed = await accessGate(
    new Request(origin + '/__access', { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: form }),
    { password, appLabel: 'QA' },
  )
  expect(passed?.status).toBe(303)
  gateCookie = passed?.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(gateCookie.startsWith(ACCESS_GATE_COOKIE + '=')).toBe(true)
}, 180000)
afterAll(async () => {
  await fixture?.close()
  vi.unstubAllEnvs()
  jar.clear()
})
function login(email: string, totp: string, cookie = gateCookie, base = origin, requestOrigin = base) {
  return new Request(base + '/login/qa-session', {
    method: 'POST',
    headers: { origin: requestOrigin, 'content-type': 'application/json', cookie },
    body: JSON.stringify({ email, totp }),
  })
}
function assertDenied(resp: Response, status: number) {
  expect(resp.status).toBe(status)
  expect(resp.headers.get('set-cookie')).toBeNull()
}
describe('Track 3 legitimate QA read-only access using existing gate and enrolled staff MFA', () => {
  it('disabled/default/production and other host cannot issue a QA session', async () => {
    try {
      vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '0')
      assertDenied(await POST(login(qaEmail, computeOpsStaffTotpCodeAt(qaBundle.base32Key))), 404)
      restore()
      vi.stubEnv('APP_PROFILE', 'production')
      assertDenied(await POST(login(qaEmail, computeOpsStaffTotpCodeAt(qaBundle.base32Key))), 404)
      restore()
      assertDenied(await POST(login(qaEmail, computeOpsStaffTotpCodeAt(qaBundle.base32Key), gateCookie, 'https://prod.example.test')), 404)
    } finally {
      restore()
    }
  })
  it('requires ordinary gate cookie, same origin, owner allowlist, read-only staff and real enrolled MFA', async () => {
    try {
      const code = computeOpsStaffTotpCodeAt(qaBundle.base32Key)
      assertDenied(await POST(login(qaEmail, code, '')), 401)
      assertDenied(await POST(login(qaEmail, code, gateCookie, origin, 'https://other.example.test')), 403)
      assertDenied(await POST(login(adminEmail, computeOpsStaffTotpCodeAt(adminBundle.base32Key))), 403)
      vi.stubEnv('OPS_QA_READONLY_EMAIL', adminEmail)
      assertDenied(await POST(login(adminEmail, computeOpsStaffTotpCodeAt(adminBundle.base32Key))), 403)
      vi.stubEnv('OPS_QA_READONLY_EMAIL', noFactorEmail)
      assertDenied(await POST(login(noFactorEmail, code)), 403)
      restore()
      const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0')
      assertDenied(await POST(login(qaEmail, wrong)), 401)
    } finally {
      restore()
    }
  })
  it('issues normal short secure session using real MFA; authenticated readback, no privileged mutation, revoke', async () => {
    const code = computeOpsStaffTotpCodeAt(qaBundle.base32Key)
    const response = await POST(login(qaEmail, code))
    expect(response.status).toBe(200)
    const header = response.headers.get('set-cookie') ?? ''
    expect(header).toContain('HttpOnly')
    expect(header).toContain('Secure')
    expect(header).toContain('Max-Age=900')
    const value = header.split(';')[0]?.split('=')[1] ?? ''
    const verified = await verifyOpsSession(value, signingKey)
    expect(verified?.staffId).toBe(qaStaff)
    expect(verified?.staffRole).toBe('REVIEWER')
    expect(verified?.qaTenantIds).toEqual([tenant])
    expect((verified?.exp ?? 0) - (verified?.iat ?? 0)).toBe(900)
    const body = await response.json()
    expect(body).toEqual({ ok: true, role: 'REVIEWER', expiresInSeconds: 900 })
    expect(JSON.stringify(body)).not.toContain(value)
    jar.set(OPS_SESSION_COOKIE, value)
    const s = await session(new Request(origin + '/api/ops/session'))
    expect(s.status).toBe(200)
    const t = await tenants(new Request(origin + '/api/ops/tenants?q=QA%20Session%20Alpha'))
    expect(t.status).toBe(200)
    expect((await t.json()).tenants.map((x: { tenantId: string }) => x.tenantId)).toEqual([tenant])
    expect((await audit(new Request(origin + '/api/ops/audit?view=staff'))).status).toBe(403)
    expect((await audit(new Request(origin + '/api/ops/audit?view=staff&tenantId=' + unrelatedTenant))).status).toBe(403)
    const a = await audit(new Request(origin + '/api/ops/audit?view=staff&requestId=qa-session-marker&limit=2&tenantId=' + tenant))
    expect(a.status).toBe(200)
    expect((await a.json()).items).toHaveLength(1)
    const d = await decision(
      new Request(origin + '/api/ops/kyb/cases/' + tenant + '/decision', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ caseId: tenant }) },
    )
    expect(d.status).toBe(403)
    assertDenied(await POST(login(qaEmail, code)), 401)
    const logout = await DELETE(
      new Request(origin + '/login/qa-session', { method: 'DELETE', headers: { origin, cookie: gateCookie + '; ' + OPS_SESSION_COOKIE + '=' + value } }),
    )
    expect(logout.status).toBe(200)
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
    const revoked = await session(new Request(origin + '/api/ops/session'))
    expect(revoked.status).toBe(401)
  }, 60000)
})
