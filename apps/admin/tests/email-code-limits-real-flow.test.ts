// A1-11, A1-12: limits on e-mail sign-in codes, counted per address and stored.
// Five codes per address in 15 minutes; fifteen wrong codes within an hour pause new codes for 15 minutes.
// Real sign-in actions, passkey handlers, migrations and `admin` entry; only the clock, the cookie jar and the mail delivery are controlled.
// PGlite runs one transaction at a time: the parallel case catches "check first, count later", not a missing lock on a real server.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { recordMerchantLoginEventInDb } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn(), mail: vi.fn() }))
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

import { POST as passkeyOptions } from '@/app/api/auth/passkeys/login/options/route'
import { POST as passkeyVerify } from '@/app/api/auth/passkeys/login/verify/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import type { LoginState } from '@/app/login/state'
import { configureAdminAuthBackend, startEmailLogin } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const SECOND = 1000
const MINUTE = 60 * SECOND
const CODES_PER_WINDOW = 5
const TRIES_PER_CODE = 5

type Person = { userId: string; email: string }

describe('A1-11 limits on e-mail sign-in codes', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let seq = 0

  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)
  /** Same database, empty process memory */
  const restart = () => configureAdminAuthBackend({ db, otpDeliverer: browser.mail })

  /** An address nobody has used in an earlier case */
  const newAddress = () => {
    seq += 1
    return `person${seq}@limits.test`
  }
  /** The owner of a workspace of their own */
  const newOwner = async (): Promise<Person> => {
    const email = newAddress()
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const insert = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      const tenantId = await insert(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [`limits-${seq}`],
      )
      const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      return { userId, email }
    })
  }

  const ask = (email: string): Promise<LoginState> => {
    const form = new FormData()
    form.set('email', email)
    return requestCode({ step: 'email' }, form)
  }
  const enter = (prev: LoginState, code: string): Promise<LoginState | string> => {
    const form = new FormData()
    form.set('code', code)
    return verifyCode(prev, form).catch((e: Error) => e.message)
  }
  const expectSent = (state: LoginState, label?: string) => {
    expect(state, label).toMatchObject({ step: 'code' })
    expect(state.devCode, label).toMatch(/^\d{6}$/)
  }
  /** Refused, with the wait in seconds and no code issued */
  const expectRefused = (state: LoginState, waitMs: number, label?: string) => {
    expect(state, label).toMatchObject({ step: 'email', error: 'limited' })
    expect(state.devCode, label).toBeUndefined()
    expect(Math.abs((state.retryAfterSec ?? Number.NaN) - waitMs / SECOND), `${label}: wait ${state.retryAfterSec}s`).toBeLessThanOrEqual(1)
  }
  /** One new code in a fresh browser, then that many wrong entries; returns every answer without the code itself */
  const guess = async (email: string, times = TRIES_PER_CODE) => {
    browser.jar = new Map()
    let state = await ask(email)
    expectSent(state)
    const bad = state.devCode === '000000' ? '111111' : '000000'
    const answers: unknown[] = []
    for (let i = 0; i < times; i += 1) {
      state = (await enter(state, bad)) as LoginState
      const { devCode: _code, email: _email, ...shown } = state
      answers.push(shown)
    }
    return answers
  }
  /** Fifteen wrong codes over three codes, 16 minutes apart, so neither the request limit nor one code's own limit is involved */
  const guessFifteen = async (email: string) => {
    const answers = await guess(email)
    pass(16 * MINUTE)
    answers.push(...(await guess(email)))
    pass(16 * MINUTE)
    answers.push(...(await guess(email)))
    return answers
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
  }, 120_000)

  beforeEach(() => {
    browser.jar = new Map()
    browser.mail.mockClear()
    restart()
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  describe('wrong codes', () => {
    it.each(['registered', 'unregistered'])('add up across codes for one %s address and pause new codes for 15 minutes', async (kind) => {
      const email = kind === 'registered' ? (await newOwner()).email : newAddress()
      await guessFifteen(email)
      const pausedAt = Date.now()
      browser.mail.mockClear()

      expectRefused(await ask(email), 15 * MINUTE, 'right away')
      restart()
      // Asking again and again neither shortens nor prolongs it
      for (let i = 1; i <= 7; i += 1) {
        pass(2 * MINUTE)
        expectRefused(await ask(i % 2 ? email : ` ${email.toUpperCase()} `), pausedAt + 15 * MINUTE - Date.now(), `${2 * i} minutes in`)
      }
      expect(browser.mail).not.toHaveBeenCalled()
      expectSent(await ask(newAddress()), 'another address')

      vi.setSystemTime(pausedAt + 15 * MINUTE + SECOND)
      const sent = await ask(email)
      expectSent(sent, 'after the pause')
      if (kind === 'registered') expect(await enter(sent, sent.devCode ?? '')).toBe('redirect:/')
    })

    it('do not pause new codes after fourteen, or after fifteen spread over more than an hour', async () => {
      const typos = newAddress()
      await guess(typos)
      await guess(typos)
      await guess(typos, 4)
      expectSent(await ask(typos), 'fourteen')

      const slow = newAddress()
      await guess(slow)
      pass(35 * MINUTE)
      await guess(slow)
      pass(35 * MINUTE)
      await guess(slow)
      expectSent(await ask(slow), 'fifteen in seventy minutes')
    })
  })

  describe('requested codes', () => {
    it('stop after five for one address and start again when the first is 15 minutes old', async () => {
      const { email } = await newOwner()
      const firstAt = Date.now()
      for (let i = 1; i <= CODES_PER_WINDOW; i += 1) {
        expectSent(await ask(email), `code ${i}`)
        pass(MINUTE)
      }
      restart()
      for (const spelling of [email, email.toUpperCase(), ` ${email}`]) {
        expectRefused(await ask(spelling), firstAt + 15 * MINUTE - Date.now(), spelling)
      }
      expect(browser.mail).toHaveBeenCalledTimes(CODES_PER_WINDOW)
      expectSent(await ask((await newOwner()).email), 'the owner of another workspace')

      vi.setSystemTime(firstAt + 15 * MINUTE + SECOND)
      expectSent(await ask(email), 'the first one has aged out')
      expectRefused(await ask(email), MINUTE - SECOND, 'only one place was free')
    })

    it('start from zero after a completed sign-in, which only the mailbox owner can do', async () => {
      const { email } = await newOwner()
      for (let i = 1; i <= CODES_PER_WINDOW + 2; i += 1) {
        const sent = await ask(email)
        expectSent(sent, `sign-in ${i}`)
        expect(await enter(sent, sent.devCode ?? '')).toBe('redirect:/')
        pass(SECOND)
      }
    })

    it('are counted once each when twelve requests arrive together', async () => {
      const email = newAddress()
      const answers = await Promise.allSettled(Array.from({ length: 12 }, () => startEmailLogin(email)))
      expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(CODES_PER_WINDOW)
      expect(answers.flatMap((a) => (a.status === 'rejected' ? [a.reason.code] : []))).toEqual(Array(7).fill('rate_limited'))
      expect(browser.mail).toHaveBeenCalledTimes(CODES_PER_WINDOW)
    })
  })

  it('answers alike whether or not the address has an account', async () => {
    const run = async (email: string) => {
      const answers = await guessFifteen(email)
      const { email: _email, devCode: _code, ...refused } = await ask(email)
      return [...answers, refused]
    }
    const known = await run((await newOwner()).email)
    const unknown = await run(newAddress())
    expect(known).toEqual(unknown)
    expect(known.at(-1)).toMatchObject({ step: 'email', error: 'limited' })
  })

  describe('a stranger who only knows the address', () => {
    /** A verified passkey stored for the person, and a browser that signs in with it */
    const withPasskey = async ({ userId }: Person) => {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      const id = randomBytes(32)
      await db.asAuth({ userId }, (tx) =>
        tx.query(
          "INSERT INTO auth_factor (user_id, kind, label, credential_id, public_key, sign_count, verified_at) VALUES (app_user_id(), 'PASSKEY', 'Laptop', $1, $2, 0, now())",
          [id, publicKey.export({ format: 'der', type: 'spki' })],
        ),
      )
      const post = (step: string, body: unknown) =>
        new Request(`${ORIGIN}/api/auth/passkeys/login/${step}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      let counter = 0
      return async () => {
        browser.jar = new Map()
        const { challenge } = (await (await passkeyOptions(post('options', {}))).json()) as { challenge: string }
        counter += 1
        const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: ORIGIN }))
        const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest()
        const data = Buffer.concat([sha256(new URL(ORIGIN).hostname), Buffer.from([0x05, 0, 0, 0, counter])])
        const res = await passkeyVerify(
          post('verify', {
            credential: {
              id: id.toString('base64url'),
              clientDataJSON: client.toString('base64url'),
              authenticatorData: data.toString('base64url'),
              signature: sign('sha256', Buffer.concat([data, sha256(client)]), privateKey).toString('base64url'),
              userHandle: Buffer.from(userId.replaceAll('-', ''), 'hex').toString('base64url'),
            },
          }),
        )
        return res.status
      }
    }

    it('cannot stop the owner from signing in with a passkey', async () => {
      const owner = await newOwner()
      const passkeySignIn = await withPasskey(owner)
      expect(await passkeySignIn()).toBe(200)
      pass(MINUTE)

      await guess(owner.email)
      expect(await passkeySignIn(), 'after five wrong e-mail codes').toBe(200)
      expect(await currentSession()).toMatchObject({ userId: owner.userId })

      await guess(owner.email)
      await guess(owner.email)
      browser.jar = new Map()
      expect((await ask(owner.email)).error).toBe('limited')
      expect(await passkeySignIn(), 'while new e-mail codes are refused').toBe(200)
    })

    it('still leaves the passkey closed after five wrong authenticator codes', async () => {
      const owner = await newOwner()
      const passkeySignIn = await withPasskey(owner)
      expect(await passkeySignIn()).toBe(200)
      for (let i = 0; i < 5; i += 1) {
        pass(SECOND)
        await recordMerchantLoginEventInDb(db, { ...owner, event: 'MFA_FAILED', method: 'TOTP', failureReason: 'wrong_totp_code' })
      }
      expect(await passkeySignIn()).toBe(403)
    })

    it('does not cancel the code the owner already has when a further request is refused', async () => {
      const owner = await newOwner()
      for (let i = 1; i < CODES_PER_WINDOW; i += 1) expectSent(await ask(owner.email))
      const sent = await ask(owner.email)
      expectSent(sent)
      const ownersBrowser = browser.jar

      browser.jar = new Map()
      expect((await ask(owner.email)).error).toBe('limited')
      expect(browser.jar.size).toBe(0)

      browser.jar = ownersBrowser
      expect(await enter(sent, sent.devCode ?? '')).toBe('redirect:/')
      expect(await currentSession()).toMatchObject({ userId: owner.userId })
    })
  })
})
