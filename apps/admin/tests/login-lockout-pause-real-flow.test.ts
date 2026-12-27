// A1-11: five wrong codes in a row pause sign-in for 15 minutes. The pause must last its full length however many attempts
// follow, end on time, cover the authenticator and the recovery-code step alike, and hold against parallel guesses.
// Real sign-in actions, route handlers, migrations and `admin` entry; only the clock and the cookie jar are controlled.
// PGlite runs one transaction at a time: these cases catch "check first, count later", not a missing row lock on a real server.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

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

import { DELETE as turnOff } from '@/app/api/account/2fa/route'
import { POST as confirm } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enroll } from '@/app/api/account/2fa/totp/enroll/route'
import { POST as verify } from '@/app/api/account/2fa/verify/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import type { LoginState } from '@/app/login/state'
import { configureAdminAuthBackend, SESSION_COOKIE } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const SECOND = 1000
const MINUTE = 60 * SECOND
const ALLOWED = 5
const TO_SECOND_STEP = 'redirect:/login/recover'

type Method = 'totp' | 'recovery_code'
type Person = { tenantId: string; userId: string; email: string }
type Enrolled = Person & { key: string; codes: string[] }

describe('A1-11 the 15-minute sign-in pause', () => {
  let tdb: TestDb
  let seq = 0

  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)
  const at = (ms: number) => vi.setSystemTime(ms)

  /** A fresh owner in a fresh workspace, or a colleague in an existing one, so no case inherits earlier failures. */
  const newPerson = (workspace?: string): Promise<Person> => {
    seq += 1
    const email = `person${seq}@pause.test`
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const insert = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      const tenantId =
        workspace ??
        (await insert(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [`pause-${seq}`],
        ))
      const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [
        tenantId,
        userId,
        workspace ? 'ADMIN' : 'OWNER',
      ])
      return { tenantId, userId, email }
    })
  }

  const askCode = async (email: string): Promise<LoginState> => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    expect(sent.devCode).toMatch(/^\d{6}$/)
    return sent
  }
  const enterCode = (prev: LoginState, code: string): Promise<LoginState | string> => {
    const form = new FormData()
    form.set('code', code)
    return verifyCode(prev, form).catch((e: Error) => e.message)
  }
  /** Email step with the right code, in a fresh browser */
  const signIn = async ({ email }: Person) => {
    const sent = await askCode(email)
    return enterCode(sent, sent.devCode ?? '')
  }

  const send = async (handler: (r: Request) => Promise<Response>, method: string, body?: unknown) => {
    const res = await handler(
      new Request(`${ORIGIN}/api/account/2fa`, {
        method,
        headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const secondStep = (method: Method, code: string) => send(verify, 'POST', { method, code })

  /** Somebody with two-factor on, waiting at the second step of sign-in */
  const atSecondStep = async (workspace?: string): Promise<Enrolled> => {
    const person = await newPerson(workspace)
    expect(await signIn(person)).toBe('redirect:/')
    const key = String((await send(enroll, 'POST')).body.manualKey).replace(/\s/g, '')
    const done = await send(confirm, 'POST', { code: computeMerchantTotpCodeAt(key, Date.now()) })
    expect(done.status).toBe(200)
    pass(MINUTE)
    expect(await signIn(person)).toBe(TO_SECOND_STEP)
    return { ...person, key, codes: done.body.recoveryCodes as string[] }
  }

  const rightCode = ({ key }: Enrolled) => computeMerchantTotpCodeAt(key, Date.now())
  /** Well-formed, and not produced by any time step near now */
  const wrongCode = ({ key }: Enrolled) => {
    const near = [-2, -1, 0, 1, 2].map((step) => computeMerchantTotpCodeAt(key, Date.now() + step * 30 * SECOND))
    return ['000000', '111111', '222222', '333333', '444444', '555555'].find((code) => !near.includes(code)) ?? ''
  }
  const wrongFor = (who: Enrolled, method: Method) => (method === 'totp' ? wrongCode(who) : 'zzzz-zzzz')

  /** Five wrong codes, one second apart; returns the moment of the fifth */
  const triggerPause = async (who: Enrolled, method: Method = 'totp') => {
    for (let attempt = 1; attempt <= ALLOWED; attempt += 1) {
      pass(SECOND)
      expect((await secondStep(method, wrongFor(who, method))).status, `wrong code ${attempt}`).toBe(401)
    }
    return Date.now()
  }
  const expectPaused = async (answer: ReturnType<typeof secondStep>, pausedAt: number, label?: string) => {
    const { status, body } = await answer
    expect(status, label).toBe(429)
    const left = Math.ceil((pausedAt + 15 * MINUTE - Date.now()) / SECOND)
    expect(Math.abs(Number(body.retryAfterSec) - left), `retryAfterSec ${body.retryAfterSec}, really left ${left}`).toBeLessThanOrEqual(1)
    expect(await currentSession()).toBeNull()
  }
  const failureReasons = ({ userId }: Person) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const { rows } = await tx.query<{ failure_reason: string }>(
        "SELECT failure_reason FROM login_event WHERE user_id = $1 AND event IN ('LOGIN_FAILED', 'MFA_FAILED') ORDER BY created_at, id",
        [userId],
      )
      return rows.map((row) => row.failure_reason)
    })
  const tally = (answers: readonly { status: number }[]) => {
    const count: Record<number, number> = {}
    for (const { status } of answers) count[status] = (count[status] ?? 0) + 1
    return count
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  describe('lasts 15 minutes and then ends', () => {
    it.each(['totp', 'recovery_code'] as const)('stays closed through 40 more %s attempts, then accepts the right code', async (method) => {
      const who = await atSecondStep()
      const pausedAt = await triggerPause(who)
      for (let attempt = 1; attempt <= 40; attempt += 1) {
        pass(15 * SECOND)
        await expectPaused(secondStep(method, wrongFor(who, method)), pausedAt, `attempt ${attempt} during the pause`)
      }
      at(pausedAt + 14 * MINUTE + 50 * SECOND)
      await expectPaused(secondStep('totp', rightCode(who)), pausedAt, 'right code, ten seconds early')

      at(pausedAt + 15 * MINUTE + SECOND)
      expect((await secondStep('totp', rightCode(who))).status).toBe(200)
      expect(await currentSession()).toMatchObject({ tenantId: who.tenantId, userId: who.userId })
    })

    it('lasts its full length when the five wrong codes were minutes apart', async () => {
      const who = await atSecondStep()
      for (let attempt = 1; attempt <= ALLOWED; attempt += 1) {
        pass(3 * MINUTE)
        expect((await secondStep('totp', wrongCode(who))).status, `wrong code ${attempt}`).toBe(401)
      }
      const pausedAt = Date.now()
      at(pausedAt + 10 * MINUTE)
      await expectPaused(secondStep('totp', rightCode(who)), pausedAt)
      at(pausedAt + 15 * MINUTE + SECOND)
      expect((await secondStep('totp', rightCode(who))).status).toBe(200)
    })

    it('is not prolonged by wrong email codes entered during it', async () => {
      const who = await newPerson()
      const guessFive = async () => {
        let state = await askCode(who.email)
        const bad = state.devCode === '000000' ? '111111' : '000000'
        for (let i = 0; i < ALLOWED; i += 1) state = (await enterCode(state, bad)) as LoginState
        expect(state).toMatchObject({ step: 'code', error: 'invalidCode' })
      }
      await guessFive()
      const pausedAt = Date.now()
      at(pausedAt + 10 * MINUTE)
      await guessFive()
      expect(await signIn(who)).toMatchObject({ step: 'code' })
      expect(browser.jar.has(SESSION_COOKIE)).toBe(false)

      at(pausedAt + 15 * MINUTE + SECOND)
      expect(await signIn(who)).toBe('redirect:/')
      expect(await currentSession()).toMatchObject({ userId: who.userId })
    })
  })

  describe('covers the whole second step', () => {
    it('refuses a correct recovery code while paused and does not spend it', async () => {
      const who = await atSecondStep()
      const pausedAt = await triggerPause(who)
      const [spare = ''] = who.codes
      pass(MINUTE)
      await expectPaused(secondStep('recovery_code', spare), pausedAt)

      at(pausedAt + 15 * MINUTE + SECOND)
      expect(await secondStep('recovery_code', spare)).toMatchObject({ status: 200, body: { remainingCodes: 9 } })
      expect(await currentSession()).toMatchObject({ userId: who.userId })
    })

    it('starts after five wrong recovery codes too, for both kinds of code', async () => {
      const who = await atSecondStep()
      const pausedAt = await triggerPause(who, 'recovery_code')
      pass(MINUTE)
      await expectPaused(secondStep('totp', rightCode(who)), pausedAt)
      await expectPaused(secondStep('recovery_code', who.codes[0] ?? ''), pausedAt)
    })

    it('cannot be shed by starting sign-in again', async () => {
      const who = await atSecondStep()
      await triggerPause(who)
      pass(MINUTE)
      expect(await signIn(who)).toMatchObject({ step: 'code' })
      expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
    })
  })

  describe('holds against parallel guesses', () => {
    it.each(['totp', 'recovery_code'] as const)('judges five of 20 simultaneous wrong %s codes', async (method) => {
      const who = await atSecondStep()
      const code = wrongFor(who, method)
      expect(tally(await Promise.all(Array.from({ length: 20 }, () => secondStep(method, code))))).toEqual({ 401: ALLOWED, 429: 15 })
      expect((await secondStep('totp', rightCode(who))).status).toBe(429)
      expect(await currentSession()).toBeNull()
    })

    it('shares one allowance between both kinds of code and earlier failures', async () => {
      const who = await atSecondStep()
      for (let i = 0; i < 3; i += 1) expect((await secondStep('totp', wrongCode(who))).status).toBe(401)
      const guesses = Array.from({ length: 16 }, (_, i): Method => (i % 2 ? 'totp' : 'recovery_code'))
      const answers = await Promise.all(guesses.map((method) => secondStep(method, wrongFor(who, method))))
      expect(tally(answers)).toEqual({ 401: 2, 429: 14 })
    })

    // Overlapping requests, or two servers a second apart, are not counted in the order of their timestamps
    it('counts failures stamped slightly later than the current attempt', async () => {
      const who = await atSecondStep()
      for (let attempt = 1; attempt <= ALLOWED; attempt += 1) {
        pass(-SECOND)
        expect((await secondStep('totp', wrongCode(who))).status, `wrong code ${attempt}`).toBe(401)
      }
      pass(-SECOND)
      expect((await secondStep('totp', rightCode(who))).status).toBe(429)
      expect(await currentSession()).toBeNull()
    })

    it('applies to turning two-factor off from a signed-in browser', async () => {
      const who = await atSecondStep()
      expect((await secondStep('totp', rightCode(who))).status).toBe(200)
      pass(MINUTE)
      const code = wrongCode(who)
      expect(tally(await Promise.all(Array.from({ length: 20 }, () => send(turnOff, 'DELETE', { code }))))).toEqual({ 401: ALLOWED, 429: 15 })
      expect((await send(turnOff, 'DELETE', { code: rightCode(who) })).status).toBe(429)
    })

    it('accepts one recovery code once when it is sent three times at the same moment', async () => {
      const who = await atSecondStep()
      const [code = ''] = who.codes
      const answers = await Promise.all([1, 2, 3].map(() => secondStep('recovery_code', code)))
      expect(tally(answers)).toEqual({ 200: 1, 409: 2 })
    })
  })

  describe('leaves everybody else alone', () => {
    it('does not pause a person after four typos, and a sign-in clears them', async () => {
      const who = await atSecondStep()
      for (let round = 1; round <= 2; round += 1) {
        for (const method of ['totp', 'recovery_code', 'totp', 'recovery_code'] as const) {
          pass(SECOND)
          expect((await secondStep(method, wrongFor(who, method))).status).toBe(401)
        }
        pass(MINUTE)
        expect((await secondStep('totp', rightCode(who))).status, `round ${round}`).toBe(200)
        expect(await currentSession()).toMatchObject({ userId: who.userId })
        pass(MINUTE)
        expect(await signIn(who)).toBe(TO_SECOND_STEP)
      }
    })

    // Without an authenticator there is no recovery code to guess, so there is nothing to count
    it('does not count recovery-shaped codes from a member who has no authenticator', async () => {
      const who = await newPerson()
      expect(await signIn(who)).toBe('redirect:/')
      for (let attempt = 1; attempt <= ALLOWED; attempt += 1) {
        pass(SECOND)
        expect(await send(turnOff, 'DELETE', { code: 'zzzz-zzzz' }), `code ${attempt}`).toMatchObject({ status: 401, body: { code: 'unauthenticated' } })
      }
      expect(await failureReasons(who)).toEqual([])
      expect(await signIn(who)).toBe('redirect:/')
      expect(await currentSession()).toMatchObject({ userId: who.userId })
    })

    it('still counts them for a member who has one', async () => {
      const who = await atSecondStep()
      expect((await secondStep('totp', rightCode(who))).status).toBe(200)
      for (let attempt = 1; attempt <= ALLOWED; attempt += 1) {
        pass(SECOND)
        expect((await send(turnOff, 'DELETE', { code: 'zzzz-zzzz' })).status, `code ${attempt}`).toBe(401)
      }
      expect(await failureReasons(who)).toEqual(Array(ALLOWED).fill('invalid_recovery_code'))
      expect((await send(turnOff, 'DELETE', { code: who.codes[0] })).status).toBe(429)
      expect(await signIn(who)).toMatchObject({ step: 'code' })
      expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
    })

    it('does not pause a colleague in the same workspace or the owner of another one', async () => {
      const who = await atSecondStep()
      const pausedBrowser = browser.jar
      const colleague = await atSecondStep(who.tenantId)
      const colleagueBrowser = browser.jar
      const stranger = await atSecondStep()
      const strangerBrowser = browser.jar

      browser.jar = pausedBrowser
      const pausedAt = await triggerPause(who)
      await expectPaused(secondStep('totp', rightCode(who)), pausedAt)

      for (const [person, jar] of [
        [colleague, colleagueBrowser],
        [stranger, strangerBrowser],
      ] as const) {
        browser.jar = jar
        expect((await secondStep('totp', rightCode(person))).status).toBe(200)
        expect(await currentSession()).toMatchObject({ tenantId: person.tenantId, userId: person.userId })
      }

      // Their success does not lift the pause either
      browser.jar = pausedBrowser
      await expectPaused(secondStep('totp', rightCode(who)), pausedAt)
    })
  })
})
