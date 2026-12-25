// A1-08 recovery codes: a member whose phone is gone signs in with one recovery code and must then be able to replace the
// lost authenticator with another. Real sign-in actions, handlers, migrations and `admin` database entry.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

import { POST as recoveryCodes } from '@/app/api/account/2fa/recovery-codes/route'
import { GET as status, DELETE as turnOff } from '@/app/api/account/2fa/route'
import { POST as confirm } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enroll } from '@/app/api/account/2fa/totp/enroll/route'
import { POST as verify } from '@/app/api/account/2fa/verify/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'

describe('A1-08 a member who lost the authenticator', () => {
  let tdb: TestDb
  let ownerCodes: string[] = []
  let otherCodes: string[] = []

  const send = (handler: (r: Request) => Promise<Response>, method: string, body?: unknown) =>
    handler(
      new Request(`${ORIGIN}/api/account/2fa`, {
        method,
        headers: { origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
  const signIn = async (email: string) => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:')
  }
  const turnOn = async (): Promise<string[]> => {
    const setup = (await (await send(enroll, 'POST')).json()) as { manualKey: string }
    vi.setSystemTime(Date.now() + 31_000)
    const res = await send(confirm, 'POST', { code: computeMerchantTotpCodeAt(setup.manualKey.replace(/\s/g, ''), Date.now()) })
    expect(res.status).toBe(200)
    return ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes
  }
  const state = async () => (await (await status()).json()) as { enabled: boolean; recoveryCodesRemaining: number }
  const code = (codes: string[], i: number) => codes[i] ?? ''

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        await tx.query("INSERT INTO user_account (email, display_name) VALUES ('owner@' || $1 || '.test', $1)", [slug])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = 'owner@' || $1 || '.test'",
          [slug],
        )
      }
    })
    await signIn('owner@other.test')
    otherCodes = await turnOn()
    await signIn('owner@acme.test')
    ownerCodes = await turnOn()
  }, 120_000)

  // Every test starts as the member does: no phone, one recovery code spent to get in
  let spent = 0
  beforeEach(async () => {
    vi.setSystemTime(Date.now() + 16 * 60_000)
    await signIn('owner@acme.test')
    expect((await send(verify, 'POST', { method: 'recovery_code', code: code(ownerCodes, spent++) })).status).toBe(200)
    expect(await currentSession()).not.toBeNull()
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('refuses a spent code, a made-up code and another account’s code, and leaves two-step verification on', async () => {
    for (const bad of [code(ownerCodes, 0), 'ZZZZ-ZZZZ', code(otherCodes, 0)]) {
      for (const [handler, method] of [
        [turnOff, 'DELETE'],
        [recoveryCodes, 'POST'],
      ] as const) {
        // Kept below the five-failure pause so every refusal is about the code
        vi.setSystemTime(Date.now() + 16 * 60_000)
        expect((await send(handler, method, { code: bad })).status, `${method} ${bad === 'ZZZZ-ZZZZ' ? 'made-up' : 'known'}`).toBe(401)
      }
    }
    expect(await state()).toMatchObject({ enabled: true, recoveryCodesRemaining: 9 })
  })

  it('gets a fresh set of recovery codes with an unused one', async () => {
    const res = await send(recoveryCodes, 'POST', { code: code(ownerCodes, spent++) })
    expect(res.status).toBe(200)
    const fresh = ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes
    expect(fresh).toHaveLength(10)
    // The code used and every other old one no longer works
    expect((await send(recoveryCodes, 'POST', { code: code(ownerCodes, spent - 1) })).status).toBe(401)
    expect((await send(recoveryCodes, 'POST', { code: code(ownerCodes, 9) })).status).toBe(401)
    expect((await state()).recoveryCodesRemaining).toBe(10)
    ownerCodes = fresh
    spent = 0
  })

  it('turns the lost authenticator off with an unused code and sets up a new one', async () => {
    const res = await send(turnOff, 'DELETE', { code: code(ownerCodes, spent++).toLowerCase() })
    expect(res.status).toBe(200)
    expect((await state()).enabled).toBe(false)
    expect(await turnOn()).toHaveLength(10)
    expect(await state()).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 })

    // The other workspace's owner keeps their own protection and codes
    await signIn('owner@other.test')
    expect(await currentSession()).toBeNull()
    expect((await send(verify, 'POST', { method: 'recovery_code', code: code(otherCodes, 0) })).status).toBe(200)
  })
})
