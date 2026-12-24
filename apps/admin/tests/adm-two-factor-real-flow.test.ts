// Page item #114 /settings/two-factor: turn it on, sign in with it, use a recovery code, turn it off. Real sign-in actions,
// handlers, migrations and `admin` database entry; only the clock and the browser cookie jar are controlled.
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

import { POST as recoveryCodes } from '@/app/api/account/2fa/recovery-codes/route'
import { GET as status, DELETE as turnOff } from '@/app/api/account/2fa/route'
import { POST as confirm } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enroll } from '@/app/api/account/2fa/totp/enroll/route'
import { POST as verify } from '@/app/api/account/2fa/verify/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeOneTimeRecoveryCodes, normalizeTotpEnrollment, resolveTwoFactorStatusFromHttp } from '@/app/settings/two-factor/two-factor-model'
import { configureAdminAuthBackend } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const OWNER = 'owner@acme.test'

describe('#114 two-factor authentication', () => {
  let tdb: TestDb
  let key = ''
  let codes: readonly string[] = []

  /** `redirect:` target of a full email sign-in in a fresh browser */
  const signIn = async (email: string, next?: string): Promise<{ jar: Map<string, string>; to: string }> => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    if (next) form.set('next', next)
    const to = await verifyCode(sent, form).then(
      () => 'no redirect',
      (e: Error) => e.message,
    )
    return { jar: browser.jar, to }
  }
  const send = (handler: (r: Request) => Promise<Response>, method: string, body?: unknown, origin = ORIGIN) =>
    handler(
      new Request(`${ORIGIN}/api/account/2fa`, {
        method,
        headers: { origin, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
  const state = async () => {
    const res = await status()
    return resolveTwoFactorStatusFromHttp(res.status, await res.json())
  }
  /** A code is accepted once, so every use moves to the next 30-second window */
  const nextCode = () => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(key, Date.now())
  }
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000')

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
      for (const [slug, email] of [
        ['acme', OWNER],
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

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('turns on only with a correct code and keeps this browser signed in', async () => {
    const other = await signIn(OWNER)
    const laptop = await signIn(OWNER)
    expect(laptop.to).toBe('redirect:/')
    expect((await state()).status).toBe('disabled')
    expect((await send(enroll, 'POST', undefined, 'https://evil.example')).status).toBe(403)

    const started = await send(enroll, 'POST')
    const setup = normalizeTotpEnrollment(await started.json())
    expect(setup?.accountName).toBe(OWNER)
    key = setup?.manualKey ?? ''
    expect((await state()).status).toBe('disabled')

    const code = nextCode()
    expect((await send(confirm, 'POST', { code: wrong(code) })).status).toBe(401)
    expect((await state()).status).toBe('disabled')
    const done = await send(confirm, 'POST', { code })
    codes = normalizeOneTimeRecoveryCodes(((await done.json()) as { recoveryCodes: unknown }).recoveryCodes) ?? []
    expect(codes).toHaveLength(10)
    expect(await state()).toMatchObject({ status: 'enabled', recoveryCodesRemaining: 10, accountLabel: OWNER })
    expect((await send(enroll, 'POST')).status).toBe(409)

    browser.jar = other.jar
    expect(await currentSession()).toBeNull()
  })

  it('asks for the second code at sign-in and opens nothing before it', async () => {
    const { to } = await signIn(OWNER, '/inquiries')
    expect(to).toBe('redirect:/login/recover?next=%2Finquiries')
    expect(await currentSession()).toBeNull()
    expect((await status()).status).toBe(401)
    const code = nextCode()
    expect((await send(turnOff, 'DELETE', { code })).status).toBe(401)
    expect((await send(verify, 'POST', { method: 'totp', code: wrong(code) })).status).toBe(401)
    expect(await currentSession()).toBeNull()
    expect((await send(verify, 'POST', { method: 'totp', code })).status).toBe(200)
    expect(await currentSession()).not.toBeNull()
  })

  it('accepts a recovery code once', async () => {
    await signIn(OWNER)
    const res = await send(verify, 'POST', { method: 'recovery_code', code: codes[0]?.toUpperCase() })
    expect([res.status, ((await res.json()) as { remainingCodes: number }).remainingCodes]).toEqual([200, 9])
    expect(await currentSession()).not.toBeNull()
    await signIn(OWNER)
    expect((await send(verify, 'POST', { method: 'recovery_code', code: codes[0]?.toUpperCase() })).status).toBe(409)
    expect(await currentSession()).toBeNull()
  })

  it('replaces recovery codes and turns off only with a valid code, and never affects another account', async () => {
    expect((await signIn('owner@other.test')).to).toBe('redirect:/')
    expect((await state()).status).toBe('disabled')

    await signIn(OWNER)
    await send(verify, 'POST', { method: 'totp', code: nextCode() })
    const first = nextCode()
    expect((await send(recoveryCodes, 'POST', { code: wrong(first) })).status).toBe(401)
    const fresh = (await (await send(recoveryCodes, 'POST', { code: first })).json()) as { recoveryCodes: string[] }
    expect(fresh.recoveryCodes).toHaveLength(10)
    expect(fresh.recoveryCodes.map((c) => c.toLowerCase())).not.toContain(codes[1])

    const last = nextCode()
    expect((await send(turnOff, 'DELETE', { code: wrong(last) })).status).toBe(401)
    expect((await state()).status).toBe('enabled')
    expect((await send(turnOff, 'DELETE', { code: last })).status).toBe(200)
    expect((await state()).status).toBe('disabled')
    expect((await signIn(OWNER)).to).toBe('redirect:/')
    expect(await currentSession()).not.toBeNull()
  })
})
