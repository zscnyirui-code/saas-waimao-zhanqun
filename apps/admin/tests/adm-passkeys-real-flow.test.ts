// Passkeys end to end: a software authenticator against the real /api/auth/passkeys handlers and the real `admin` database entry.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), headers: new Headers(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => browser.headers,
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { DELETE as remove } from '@/app/api/auth/passkeys/[credentialId]/route'
import { POST as loginOptions } from '@/app/api/auth/passkeys/login/options/route'
import { POST as loginVerify } from '@/app/api/auth/passkeys/login/verify/route'
import { POST as registerOptions } from '@/app/api/auth/passkeys/register/options/route'
import { POST as registerVerify } from '@/app/api/auth/passkeys/register/verify/route'
import { GET as list } from '@/app/api/auth/passkeys/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend, totpEnv } from '@/server/auth'
import { currentSession } from '@/server/session'
import { confirmTwoFactorSetup, startTwoFactorSetup } from '@/server/two-factor-pg'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ORIGIN = 'https://admin.neutral-host.test'
const RP_ID = 'admin.neutral-host.test'
type Device = Map<string, string>
type Listed = { userId: string; codeRequired: boolean; passkeys: { id: string; nickname: string; registeredAt: string; lastUsedAt: string | null }[] }

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest()
const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url')

// Minimal CBOR writer for what an authenticator sends
const head = (major: number, n: number) =>
  n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255])
const cbor = (value: unknown): Buffer => {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') return Buffer.concat([head(3, value.length), Buffer.from(value)])
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value])
  const entries = [...(value as Map<unknown, unknown>)]
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])])
}

interface Authenticator {
  readonly id: Buffer
  readonly privateKey: KeyObject
  readonly cose: Map<number, unknown>
  userHandle: string
  counter: number
}

function newAuthenticator(alg: 'ES256' | 'RS256' = 'ES256'): Authenticator {
  const pair = alg === 'ES256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = pair.publicKey.export({ format: 'jwk' })
  const bytes = (v?: string) => Buffer.from(v ?? '', 'base64url')
  const cose = new Map<number, unknown>(
    alg === 'ES256'
      ? [
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, bytes(jwk.x)],
          [-3, bytes(jwk.y)],
        ]
      : [
          [1, 3],
          [3, -257],
          [-1, bytes(jwk.n)],
          [-2, bytes(jwk.e)],
        ],
  )
  return { id: randomBytes(32), privateKey: pair.privateKey, cose, userHandle: '', counter: 0 }
}

const authData = (flags: number, counter: number, extra = Buffer.alloc(0), rpId = RP_ID) => {
  const count = Buffer.alloc(4)
  count.writeUInt32BE(counter)
  return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, extra])
}
const clientData = (type: string, challenge: string, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge, origin }))

function attest(a: Authenticator, options: { challenge: string; user: { id: string } }, flags = 0x45) {
  a.userHandle = options.user.id
  const length = Buffer.alloc(2)
  length.writeUInt16BE(a.id.length)
  const credential = Buffer.concat([Buffer.alloc(16), length, a.id, cbor(a.cose)])
  return {
    id: b64(a.id),
    clientDataJSON: b64(clientData('webauthn.create', options.challenge)),
    attestationObject: b64(
      cbor(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData(flags, 0, credential)],
        ]),
      ),
    ),
  }
}

function assert(a: Authenticator, challenge: string, over: { origin?: string; flags?: number; counter?: number; rpId?: string } = {}) {
  const data = authData(over.flags ?? 0x05, over.counter ?? ++a.counter, Buffer.alloc(0), over.rpId)
  const client = clientData('webauthn.get', challenge, over.origin)
  return {
    id: b64(a.id),
    clientDataJSON: b64(client),
    authenticatorData: b64(data),
    signature: b64(sign('sha256', Buffer.concat([data, sha256(client)]), a.privateKey)),
    userHandle: a.userHandle,
  }
}

const post = (path: string, body: unknown, origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('passkeys', () => {
  let tdb: TestDb
  let owner: Device
  let colleague: Device
  let outsider: Device
  const laptop = newAuthenticator()
  const securityKey = newAuthenticator('RS256')

  const use = (device: Device) => {
    browser.jar = device
  }
  const signIn = async (email: string): Promise<Device> => {
    const device: Device = new Map()
    use(device)
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return device
  }
  const listed = async (device: Device): Promise<Listed> => {
    use(device)
    const res = await list(new Request(`${ORIGIN}/api/auth/passkeys`))
    expect(res.status).toBe(200)
    return (await res.json()) as Listed
  }
  const beginRegistration = async (device: Device, code?: string) => {
    use(device)
    return registerOptions(post('/api/auth/passkeys/register/options', code ? { code } : {}))
  }
  const finishRegistration = (credential: unknown, nickname?: string) => registerVerify(post('/api/auth/passkeys/register/verify', { nickname, credential }))
  const register = async (device: Device, a: Authenticator, nickname?: string, code?: string) => {
    const options = await beginRegistration(device, code)
    expect(options.status).toBe(200)
    return finishRegistration(attest(a, await options.json()), nickname)
  }
  const beginSignIn = async () => {
    const device: Device = new Map()
    use(device)
    const res = await loginOptions(post('/api/auth/passkeys/login/options', {}))
    expect(res.status).toBe(200)
    return { device, challenge: ((await res.json()) as { challenge: string }).challenge }
  }
  const finishSignIn = (credential: unknown) => loginVerify(post('/api/auth/passkeys/login/verify', { credential }))
  const del = (device: Device, id: string, code?: string) => {
    use(device)
    const req = new Request(`${ORIGIN}/api/auth/passkeys/${id}`, {
      method: 'DELETE',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      ...(code ? { body: JSON.stringify({ code }) } : {}),
    })
    return remove(req, { params: Promise.resolve({ credentialId: id }) })
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db, env: totpEnv() })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      }
      for (const [slug, email, role] of [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'colleague@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
      ]) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    owner = await signIn('owner@acme.test')
    colleague = await signIn('colleague@acme.test')
    outsider = await signIn('owner@other.test')
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('registers ES256 and RS256 passkeys and lists them only for their owner', async () => {
    expect((await register(owner, laptop, 'Work laptop')).status).toBe(201)
    expect((await register(owner, securityKey)).status).toBe(201)
    const mine = await listed(owner)
    expect(mine.passkeys.map((p) => p.nickname)).toEqual(['Work laptop', ''])
    expect(mine.passkeys[0]?.registeredAt).toBeTruthy()
    expect((await listed(colleague)).passkeys).toEqual([])
    expect((await listed(outsider)).passkeys).toEqual([])
    // the same credential cannot be registered again, by anyone
    expect((await register(outsider, { ...laptop })).status).toBe(409)
    for (const stranger of [colleague, outsider]) expect((await del(stranger, b64(laptop.id))).status).toBe(404)
    expect((await listed(owner)).passkeys).toHaveLength(2)
  })

  it('refuses a registration without user verification or with a used challenge', async () => {
    const options = await (await beginRegistration(colleague)).json()
    expect((await finishRegistration(attest(newAuthenticator(), options, 0x41))).status).toBe(422)
    expect((await finishRegistration(attest(newAuthenticator(), options))).status).toBe(412)
    // a challenge issued to one person is no good to another
    const theirs = await (await beginRegistration(colleague)).json()
    use(new Map([...colleague, ...[...outsider].filter(([k]) => k === 'admin_session')]))
    expect((await finishRegistration(attest(newAuthenticator(), theirs))).status).toBe(412)
  })

  it('signs in with a registered passkey and refuses forged or replayed answers', async () => {
    for (const a of [laptop, securityKey]) {
      const { device, challenge } = await beginSignIn()
      expect((await finishSignIn(assert(a, challenge))).status).toBe(200)
      expect(await currentSession()).not.toBeNull()
      expect((await listed(device)).passkeys).toHaveLength(2)
    }
    expect((await listed(owner)).passkeys[0]?.lastUsedAt).toBeTruthy()

    const attempt = async (make: (challenge: string) => unknown) => {
      const { device, challenge } = await beginSignIn()
      const res = await finishSignIn(make(challenge))
      expect(device.has('admin_session')).toBe(false)
      return res.status
    }
    const { device, challenge } = await beginSignIn()
    const answer = assert(laptop, challenge)
    const replay = new Map(device)
    expect((await finishSignIn(answer)).status).toBe(200)
    use(replay)
    expect((await finishSignIn(answer)).status).toBe(412)

    expect(await attempt((c) => assert(laptop, c, { origin: 'https://evil.test' }))).toBe(422)
    expect(await attempt((c) => assert(laptop, c, { counter: 1 }))).toBe(422)
    expect(await attempt((c) => ({ ...assert(laptop, c), signature: assert(securityKey, c).signature }))).toBe(422)
    // another person's account id with my credential finds nothing
    const colleagueHandle = (await listed(colleague)).userId
    expect(await attempt((c) => ({ ...assert(laptop, c), userHandle: colleagueHandle }))).toBe(404)
  })

  it('tells a member whose access was ended so, without calling the passkey unknown', async () => {
    const phone = newAuthenticator()
    expect((await register(colleague, phone, 'Phone')).status).toBe(201)
    const setStatus = (status: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          "UPDATE membership SET status = $1, suspended_at = CASE WHEN $1 = 'SUSPENDED' THEN now() END WHERE user_id = (SELECT id FROM user_account WHERE email = 'colleague@acme.test')",
          [status],
        )
      })
    const tryPhone = async () => {
      const { challenge } = await beginSignIn()
      return finishSignIn(assert(phone, challenge))
    }
    await setStatus('SUSPENDED')
    // 404 would make the browser drop a passkey that still exists
    const refused = await tryPhone()
    expect(refused.status).toBe(423)
    expect(await refused.json()).toEqual({ accessEnded: true })
    expect(browser.jar.has('admin_session')).toBe(false)
    await setStatus('ACTIVE')
    expect((await tryPhone()).status).toBe(200)
  })

  it('asks for an authenticator code once two-step verification is on, and a passkey sign-in counts as both steps', async () => {
    use(owner)
    const session = await currentSession()
    if (!session) throw new Error('signed out')
    const db = await browser.getDb()
    const { manualKey } = await startTwoFactorSetup(db, session)
    await confirmTwoFactorSetup(db, session, owner.get('admin_session') ?? '', computeMerchantTotpCodeAt(manualKey))
    expect((await listed(owner)).codeRequired).toBe(true)
    expect((await beginRegistration(owner)).status).toBe(401)
    expect((await del(owner, b64(securityKey.id))).status).toBe(401)
    expect((await del(owner, b64(securityKey.id), computeMerchantTotpCodeAt(manualKey, Date.now() + 30_000))).status).toBe(200)

    const { device, challenge } = await beginSignIn()
    expect((await finishSignIn(assert(laptop, challenge))).status).toBe(200)
    use(device)
    expect(await currentSession()).not.toBeNull()

    // a removed passkey no longer signs in
    const gone = await beginSignIn()
    expect((await finishSignIn(assert(securityKey, gone.challenge))).status).toBe(404)
  })
})
