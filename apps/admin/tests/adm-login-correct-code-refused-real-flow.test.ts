// A1-11: a correct email code that still cannot sign the person in must say why, instead of calling the code wrong.
// Real sign-in actions, migrations and `admin` database entry; only the clock and the browser cookie jar are controlled.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { requestCode, verifyCode } from '@/app/login/actions'
import type { LoginState } from '@/app/login/state'
import { configureAdminAuthBackend, SESSION_COOKIE } from '@/server/auth'
import { currentSession } from '@/server/session'

const MINUTE_MS = 60_000

describe('A1-11 a correct code that cannot sign the person in', () => {
  let tdb: TestDb

  const ask = async (email: string): Promise<LoginState> => {
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    expect(sent.devCode).toMatch(/^\d{6}$/)
    return sent
  }
  /** The state shown on the page, or `redirect:` target */
  const enter = async (prev: LoginState, code: string): Promise<LoginState | string> => {
    const form = new FormData()
    form.set('code', code)
    return verifyCode(prev, form).catch((e: Error) => e.message)
  }
  const wrong = (code = '') => (code === '000000' ? '111111' : '000000')
  const failFiveTimes = async (email: string) => {
    let state = await ask(email)
    const bad = wrong(state.devCode)
    for (let i = 0; i < 5; i++) {
      const next = await enter(state, bad)
      expect(next).toMatchObject({ step: 'code', error: 'invalidCode' })
      state = next as LoginState
    }
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [slug, email] of [
        ['acme', 'owner@acme.test'],
        ['other', 'owner@other.test'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email],
        )
      }
    })
  }, 120_000)

  beforeEach(() => {
    browser.jar = new Map()
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('says sign-in is paused and for how long after five wrong codes, then lets the person in', async () => {
    await failFiveTimes('owner@acme.test')
    vi.setSystemTime(Date.now() + 5 * MINUTE_MS)

    const fresh = await ask('owner@acme.test')
    const refused = await enter(fresh, fresh.devCode ?? '')
    expect(refused).toMatchObject({ step: 'code', email: 'owner@acme.test', error: 'limited' })
    const wait = (refused as LoginState).retryAfterSec ?? 0
    expect(wait).toBeGreaterThan(9 * 60)
    expect(wait).toBeLessThanOrEqual(10 * 60)
    expect(browser.jar.has(SESSION_COOKIE)).toBe(false)

    // Another workspace's owner is not affected by this lock
    browser.jar = new Map()
    const other = await ask('owner@other.test')
    expect(await enter(other, other.devCode ?? '')).toBe('redirect:/')

    browser.jar = new Map()
    vi.setSystemTime(Date.now() + (wait + 1) * 1000)
    const later = await ask('owner@acme.test')
    expect(await enter(later, later.devCode ?? '')).toBe('redirect:/')
    expect(await currentSession()).not.toBeNull()
  })

  it('does not reveal the pause to someone who cannot read the mailbox', async () => {
    await failFiveTimes('owner@other.test')
    const fresh = await ask('owner@other.test')
    expect(await enter(fresh, wrong(fresh.devCode))).toMatchObject({ step: 'code', error: 'invalidCode' })
    expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
  })

  it('tells the owner of a mailbox without an account that there is none, only after the right code', async () => {
    const email = 'newcomer@nobody.test'
    const first = await ask(email)
    expect(await enter(first, wrong(first.devCode))).toMatchObject({ step: 'code', error: 'invalidCode' })
    const answer = await enter(first, first.devCode ?? '')
    expect(answer).toMatchObject({ email, error: 'noAccount' })
    expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
    // The code is spent: sending it again neither signs in nor repeats the answer
    expect(await enter(first, first.devCode ?? '')).toMatchObject({ error: 'invalidCode' })
  })
})
