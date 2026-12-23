// The deployed admin is public but runs the local profile: anyone may reach sign-in and signup, nobody may read a code off the page
// unless they entered the shared team password.
import { ACCESS_GATE_COOKIE, accessGateToken } from '@platform/access-gate'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), cookies: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (k: string) => (mocks.cookies.has(k) ? { value: mocks.cookies.get(k) } : undefined) }),
}))

import { POST as postEmailCode } from '@/app/api/signup/email-code/route'
import { startEmailLogin } from '@/server/auth'
import { issueSignupEmailChallengeWithDelivery } from '@/server/signup-pg'
import { proxy } from '../src/proxy'

const HOST = 'https://admin.neutral-host.test'
const PASSWORD = 'team-test-password'

describe('public access to the deployed merchant admin', () => {
  let tdb: TestDb
  const mail = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO legal_document_version (doc_type, version, effective_at) SELECT d, '2026-12-01', now() - interval '1 day' FROM unnest(ARRAY['TERMS','PRIVACY','AUP','DPA']) d",
      )
    })
  }, 90_000)
  beforeEach(() => {
    mail.mockClear()
    mocks.cookies.clear()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADMIN_AUTH_BACKEND', 'pg')
    vi.stubEnv('DATABASE_URL', 'postgres://unused')
    vi.stubEnv('ACCESS_GATE_PASSWORD', PASSWORD)
    vi.stubEnv('RESEND_API_KEY', 'test-key')
    vi.stubGlobal('fetch', mail)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterAll(() => tdb.close())

  it('lets anonymous visitors reach sign-in and signup, and still sends every other page to /login', async () => {
    for (const path of ['/login', '/signup', '/api/signup/email-code']) {
      expect((await proxy(new NextRequest(HOST + path))).status, path).toBe(200)
    }
    for (const path of ['/', '/wallet', '/settings', '/inquiries']) {
      const res = await proxy(new NextRequest(HOST + path))
      expect([res.status, res.headers.get('location')], path).toEqual([307, `${HOST}/login`])
    }
    expect(await (await proxy(new NextRequest(`${HOST}/__access`))).text()).toContain('name="password"')
  })

  it('emails the codes to an anonymous visitor and never returns them', async () => {
    expect(await startEmailLogin('someone@merchant.test')).not.toHaveProperty('devCode')
    const signup = await issueSignupEmailChallengeWithDelivery('new@merchant.test')
    expect(signup.ok && signup.payload.devCode).toBeNull()
    expect(mail).toHaveBeenCalledTimes(2)
  })

  it('accepts the public origin behind nginx, where Next.js reports its own address, and still refuses another site', async () => {
    const post = (origin: string) =>
      postEmailCode(
        new Request('https://localhost:3100/api/signup/email-code', {
          method: 'POST',
          headers: { host: 'admin.neutral-host.test', 'x-forwarded-proto': 'https', origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'new@merchant.test' }),
        }),
      )
    expect((await post(HOST)).status).toBe(200)
    expect((await post('https://other-site.test')).status).toBe(403)
  })

  it('does not fall back to showing the code when no mail provider is configured', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    await expect(startEmailLogin('someone@merchant.test')).rejects.toMatchObject({ code: 'external_unavailable' })
    expect(await issueSignupEmailChallengeWithDelivery('new@merchant.test')).toMatchObject({ ok: false, status: 503 })
  })

  it('shows the codes to a team member who entered the shared password, not to one with a wrong cookie', async () => {
    mocks.cookies.set(ACCESS_GATE_COOKIE, 'forged')
    expect(await startEmailLogin('someone@merchant.test')).not.toHaveProperty('devCode')
    mocks.cookies.set(ACCESS_GATE_COOKIE, await accessGateToken(PASSWORD))
    expect((await startEmailLogin('someone@merchant.test')).devCode).toMatch(/^\d{6}$/)
  })
})
