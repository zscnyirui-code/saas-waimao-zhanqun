// A1-05: a session ends after 14 idle days or 60 days in all. Real sign-in actions, proxy, session store and `admin`
// database entry; only the clock and the browser are controlled, and the browser drops a cookie when its Max-Age has passed.
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Cookie = { value: string; expiresAtMs: number }
const browser = vi.hoisted(() => ({ jar: new Map<string, { value: string; expiresAtMs: number }>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-proto': 'https' }),
  cookies: async () => ({
    get: (key: string) => {
      const cookie = browser.jar.get(key)
      return cookie && cookie.expiresAtMs > Date.now() ? { value: cookie.value } : undefined
    },
    set: (key: string, value: string, options: { maxAge: number }) => browser.jar.set(key, { value, expiresAtMs: Date.now() + options.maxAge * 1000 }),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend, SESSION_COOKIE } from '@/server/auth'
import { currentSession } from '@/server/session'
import { proxy } from '../src/proxy'

const HOST = 'https://admin.neutral-host.test'
const DAY_MS = 24 * 60 * 60 * 1000
const FOURTEEN_DAYS_SEC = 14 * 24 * 60 * 60

/** The Set-Cookie line for the session, or undefined */
const sessionSetCookie = (res: Response) => res.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`))

describe('A1-05 a member who keeps working stays signed in', () => {
  let tdb: TestDb
  const start = Date.now()

  const live = (): Cookie | undefined => {
    const cookie = browser.jar.get(SESSION_COOKIE)
    return cookie && cookie.expiresAtMs > Date.now() ? cookie : undefined
  }
  const request = (path: string, method = 'GET', proto = 'https') => {
    const cookie = live()
    return new NextRequest(HOST + path, { method, headers: { 'x-forwarded-proto': proto, ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie.value}` } : {}) } })
  }
  /** Opens a page as a browser does: proxy first, its cookies are stored, then the page reads the session. */
  const openPage = async (day: number): Promise<boolean> => {
    vi.setSystemTime(start + day * DAY_MS)
    const res = await proxy(request('/inquiries'))
    if (res.status === 307) return false
    const line = sessionSetCookie(res)
    if (line) {
      const value = line.slice(line.indexOf('=') + 1).split(';')[0] ?? ''
      const maxAge = Number(/max-age=(\d+)/i.exec(line)?.[1] ?? 0)
      browser.jar.set(SESSION_COOKIE, { value, expiresAtMs: Date.now() + maxAge * 1000 })
    }
    return (await currentSession()) !== null
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('APP_PROFILE', 'local')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      )
      await tx.query("INSERT INTO user_account (email, display_name) VALUES ('owner@acme.test', 'Owner')")
      await tx.query(
        "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = 'acme' AND u.email = 'owner@acme.test'",
      )
    })
  }, 120_000)

  beforeEach(async () => {
    vi.setSystemTime(start)
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', 'owner@acme.test')
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('is still signed in on day 21 after opening the admin every week', async () => {
    expect([await openPage(7), await openPage(13), await openPage(21)]).toEqual([true, true, true])
  })

  it('is signed out after 14 days without a visit', async () => {
    expect(await openPage(5)).toBe(true)
    expect(await openPage(20)).toBe(false)
  })

  it('is signed out 60 days after signing in, however often they visit', async () => {
    for (const day of [10, 20, 30, 40, 50, 59]) expect(await openPage(day), `day ${day}`).toBe(true)
    expect(await openPage(61)).toBe(false)
  })

  it('renews the same cookie for 14 days with the same protection as at sign-in', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const value = live()?.value
      const line = sessionSetCookie(await proxy(request('/inquiries'))) ?? ''
      expect(line).toContain(`${SESSION_COOKIE}=${value};`)
      expect(line).toMatch(new RegExp(`max-age=${FOURTEEN_DAYS_SEC}(;|$)`, 'i'))
      expect(line).toMatch(/;\s*path=\/(;|$)/i)
      expect(line).toMatch(/;\s*httponly/i)
      expect(line).toMatch(/;\s*samesite=lax/i)
      expect(line).toMatch(/;\s*secure/i)
      // A browser on plain HTTP refuses to store a Secure cookie, so renewing with one there would lose the session
      const plain = sessionSetCookie(await proxy(request('/inquiries', 'GET', 'http'))) ?? ''
      expect(plain).toContain(`${SESSION_COOKIE}=${value};`)
      expect(plain).not.toMatch(/;\s*secure/i)
    } finally {
      vi.stubEnv('NODE_ENV', 'test')
    }
  })

  it('never brings the cookie back on sign-out, and gives none to an anonymous visitor', async () => {
    // Signing out is a POST to the current page or a call to the session API; both delete the cookie themselves
    expect(sessionSetCookie(await proxy(request('/inquiries', 'POST')))).toBeUndefined()
    expect(sessionSetCookie(await proxy(request('/api/auth/sessions/current', 'DELETE')))).toBeUndefined()
    browser.jar = new Map()
    expect(sessionSetCookie(await proxy(request('/login')))).toBeUndefined()
    expect(sessionSetCookie(await proxy(request('/inquiries')))).toBeUndefined()
  })
})
