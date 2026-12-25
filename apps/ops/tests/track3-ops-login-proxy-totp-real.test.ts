import { randomBytes } from 'node:crypto'
import { NextRequest } from 'next/server'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
  revokeOpsStaffSessionInDb,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

const { cookieJar, headerMap, getOpsDbMock, redirectMock } = vi.hoisted(() => {
  const values = new Map<string, string>()
  const setCalls: Array<{ name: string; value: string; options?: Record<string, unknown> }> = []
  const hdrs = new Map<string, string>()
  return {
    cookieJar: {
      values,
      setCalls,
      store: {
        get(name: string) {
          const value = values.get(name)
          return value === undefined ? undefined : { name, value }
        },
        set(name: string, value: string, options?: Record<string, unknown>) {
          setCalls.push({ name, value, options })
          if (value === '') values.delete(name)
          else values.set(name, value)
        },
      },
      clear() {
        values.clear()
        setCalls.length = 0
      },
    },
    headerMap: hdrs,
    getOpsDbMock: vi.fn(),
    redirectMock: vi.fn((target: string) => {
      throw new Error(`NEXT_REDIRECT:${target}`)
    }),
  }
})

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: () => true,
}))

vi.mock('next/headers', () => ({
  cookies: async () => cookieJar.store,
  headers: async () => new Headers(Object.fromEntries(headerMap.entries())),
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('div', { 'data-testid': 'lang-switcher' }),
}))

import { signInOpsStaffAction, signOutOpsStaffAction } from '../src/app/login/actions'
import OpsLoginPage from '../src/app/login/page'
import { proxy } from '../src/proxy'
import {
  getLocalDevExpectedTotp,
  isOpsLocalDevTotpFallbackAllowed,
  OPS_SESSION_COOKIE,
  sanitizeOpsRedirectPath,
  signOpsSession,
} from '../src/server/staff-session'

const SIGNING_SECRET = randomBytes(32).toString('hex')
const GATE_PASSWORD = randomBytes(20).toString('hex')
const STAFF_ENROLLED_ID = 'e9100000-0000-4000-8000-000000000101'
const STAFF_UNENROLLED_ID = 'e9100000-0000-4000-8000-000000000102'
const STAFF_QA_ID = 'e9100000-0000-4000-8000-000000000103'
const QA_TENANT_ID = 'a9100000-0000-4000-8000-000000000201'

const enrolledEmail = 'ops-enrolled-login@example.test'
const unenrolledEmail = 'ops-unenrolled-login@example.test'
const qaEmail = 'ops-qa-reader-login@example.test'
const enrolledBundle = generateOpsStaffTotpProvisioningBundle(enrolledEmail)
const qaBundle = generateOpsStaffTotpProvisioningBundle(qaEmail)

describe('Track 3 OPS:/login reverse-proxy public redirect, production TOTP enforcement, and QA session safety', () => {
  let fx: TestDb

  beforeAll(async () => {
    vi.stubEnv('OPS_SESSION_SECRET', SIGNING_SECRET)
    fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    const opsDb = createEntryDb(fx.appDriver, 'ops')
    getOpsDbMock.mockResolvedValue(opsDb)

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, $2, 'Ops Enrolled Admin', now()),
           ($3::uuid, $4, 'Ops Unenrolled Staff', now()),
           ($5::uuid, $6, 'Ops QA Reviewer', now())`,
        [STAFF_ENROLLED_ID, enrolledEmail, STAFF_UNENROLLED_ID, unenrolledEmail, STAFF_QA_ID, qaEmail],
      )
      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'OPERATIONS'),
           ($3::uuid, 'REVIEWER')`,
        [STAFF_ENROLLED_ID, STAFF_UNENROLLED_ID, STAFF_QA_ID],
      )
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'qa-login-tenant', 'QA Login Tenant', 'QA Login Tenant', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [QA_TENANT_ID],
      )
    })

    await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: STAFF_ENROLLED_ID, base32Key: enrolledBundle.base32Key })
    await enrollOpsStaffTotpFactorInDb(opsDb, { staffId: STAFF_QA_ID, base32Key: qaBundle.base32Key })
  }, 180_000)

  afterAll(async () => {
    cookieJar.clear()
    headerMap.clear()
    vi.unstubAllEnvs()
    await fx?.close()
  })

  it('redirects unauthenticated browser requests behind nginx to the public origin instead of upstream 127.0.0.1 localhost', async () => {
    const req = new NextRequest('http://127.0.0.1:3102/tenant-directory?q=alpha', {
      headers: {
        host: '127.0.0.1:3102',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'ops.residential-agent.com',
      },
    })
    const res = await proxy(req)
    expect(res.status).toBe(307)
    const location = res.headers.get('location') ?? ''
    expect(location).toBe('https://ops.residential-agent.com/login?next=%2Ftenant-directory%3Fq%3Dalpha')
    expect(location).not.toContain('127.0.0.1')
  })

  it('hardens sanitizeOpsRedirectPath against embedded backslashes, control characters, overlong inputs, and /__access loops', () => {
    expect(sanitizeOpsRedirectPath('/tenant-directory?q=alpha')).toBe('/tenant-directory?q=alpha')
    expect(sanitizeOpsRedirectPath('/tenants\\..\\..\\evil')).toBe('/')
    expect(sanitizeOpsRedirectPath('/tenants\r\nSet-Cookie:x=1')).toBe('/')
    expect(sanitizeOpsRedirectPath('/__access')).toBe('/')
    expect(sanitizeOpsRedirectPath('/__access?next=%2F')).toBe('/')
    expect(sanitizeOpsRedirectPath(`/${'a'.repeat(2050)}`)).toBe('/')
  })

  it('suppresses plaintext 246810 hint and blocks unenrolled fallback TOTP sign-in when NODE_ENV=production and APP_PROFILE=local', async () => {
    cookieJar.clear()
    headerMap.clear()
    headerMap.set('x-forwarded-proto', 'https')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('OPS_SESSION_SECRET', SIGNING_SECRET)

    expect(isOpsLocalDevTotpFallbackAllowed()).toBe(false)
    expect(getLocalDevExpectedTotp()).toBeNull()

    const html = renderToStaticMarkup(await OpsLoginPage({ searchParams: Promise.resolve({ next: '/tenant-directory' }) }))
    expect(html).toContain('Platform Ops Staff Sign-In')
    expect(html).not.toContain('246810')
    expect(html).not.toContain('fallback TOTP code')

    // Unenrolled staff attempting fallback code 246810 in production build must be rejected
    const fallbackFd = new FormData()
    fallbackFd.set('email', unenrolledEmail)
    fallbackFd.set('totp', '246810')
    fallbackFd.set('next', '/tenant-directory')
    const rejected = await signInOpsStaffAction({}, fallbackFd)
    expect(rejected.errorCode).toBe('totp_mismatch')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()

    // Enrolled staff with real TOTP succeeds in production build and sign-out evicts Secure cookie
    const realFd = new FormData()
    realFd.set('email', enrolledEmail)
    realFd.set('totp', computeOpsStaffTotpCodeAt(enrolledBundle.base32Key))
    realFd.set('next', '/tenant-directory')
    await expect(signInOpsStaffAction({}, realFd)).rejects.toThrow('NEXT_REDIRECT:/tenant-directory')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeTruthy()

    cookieJar.setCalls.length = 0
    await expect(signOutOpsStaffAction(new FormData())).rejects.toThrow('NEXT_REDIRECT:/login')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()
    expect(cookieJar.setCalls.at(-1)?.options).toMatchObject({ maxAge: 0, secure: true })
  })

  it('allows GET /login for QA sessions without 403 trap, clamps active QA redirect to allowed read paths, and renders login form after revocation', async () => {
    cookieJar.clear()
    redirectMock.mockClear()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', qaEmail)
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', QA_TENANT_ID)
    vi.stubEnv('ACCESS_GATE_PASSWORD', GATE_PASSWORD)
    vi.stubEnv('OPS_SESSION_SECRET', SIGNING_SECRET)

    const qaSessionId = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ id: string }>(
        `INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
         VALUES ($1::uuid, 'OPS', sha256(gen_random_uuid()::text::bytea), 'EMAIL_CODE', now(), now() + interval '15 minutes', now() + interval '15 minutes')
         RETURNING id`,
        [STAFF_QA_ID],
      )
      return res.rows[0]?.id ?? ''
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const qaCookie = await signOpsSession(
      {
        staffId: STAFF_QA_ID,
        email: qaEmail,
        role: 'REVIEWER',
        staffRole: 'REVIEWER',
        sessionId: qaSessionId,
        qaTenantIds: [QA_TENANT_ID],
        mfaVerified: true,
        iat: nowSec,
        exp: nowSec + 900,
      },
      SIGNING_SECRET,
    )

    // Proxy allows GET /login with QA cookie (passed without ACCESS_GATE_PASSWORD check by clearing gate for direct proxy unit check)
    vi.stubEnv('ACCESS_GATE_PASSWORD', '')
    const proxyLoginRes = await proxy(
      new NextRequest('http://127.0.0.1:3102/login?next=%2Fwallet-metering', {
        headers: {
          cookie: `${OPS_SESSION_COOKIE}=${qaCookie}`,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'ops.residential-agent.com',
        },
      }),
    )
    expect(proxyLoginRes.status).toBe(200)
    vi.stubEnv('ACCESS_GATE_PASSWORD', GATE_PASSWORD)

    // Active QA session visiting /login?next=/wallet-metering clamps redirect to / instead of 403 /wallet-metering
    cookieJar.values.set(OPS_SESSION_COOKIE, qaCookie)
    await expect(OpsLoginPage({ searchParams: Promise.resolve({ next: '/wallet-metering' }) })).rejects.toThrow('NEXT_REDIRECT:/')

    // Active QA session visiting /login?next=/tenant-directory?q=qa preserves allowed QA read path
    await expect(OpsLoginPage({ searchParams: Promise.resolve({ next: '/tenant-directory?q=qa' }) })).rejects.toThrow('NEXT_REDIRECT:/tenant-directory?q=qa')

    // Once revoked in PostgreSQL, stale QA cookie on GET /login renders the sign-in form cleanly
    const opsDb = createEntryDb(fx.appDriver, 'ops')
    await revokeOpsStaffSessionInDb(opsDb, { staffId: STAFF_QA_ID, sessionId: qaSessionId })
    const revokedHtml = renderToStaticMarkup(await OpsLoginPage({ searchParams: Promise.resolve({ next: '/wallet-metering' }) }))
    expect(revokedHtml).toContain('Platform Ops Staff Sign-In')
  })
})
