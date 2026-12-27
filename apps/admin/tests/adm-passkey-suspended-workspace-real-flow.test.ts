// A passkey that verifies but belongs to a member of a suspended workspace gets the same answer as the e-mail code.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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

import { POST as loginOptions } from '@/app/api/auth/passkeys/login/options/route'
import { POST as loginVerify } from '@/app/api/auth/passkeys/login/verify/route'
import { POST as registerOptions } from '@/app/api/auth/passkeys/register/options/route'
import { POST as registerVerify } from '@/app/api/auth/passkeys/register/verify/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { configureAdminAuthBackend, totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const RP_ID = 'admin.neutral-host.test'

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

function newAuthenticator(): Authenticator {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = pair.publicKey.export({ format: 'jwk' })
  const bytes = (v?: string) => Buffer.from(v ?? '', 'base64url')
  const cose = new Map<number, unknown>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, bytes(jwk.x)],
    [-3, bytes(jwk.y)],
  ])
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

describe('passkey sign-in to a suspended workspace', () => {
  let tdb: TestDb
  const device = newAuthenticator()

  const assertion = async (forge = false) => {
    browser.jar = new Map()
    const options = (await (await loginOptions(post('/api/auth/passkeys/login/options', {}))).json()) as { challenge: string }
    const answer = assert(device, options.challenge)
    const other = newAuthenticator()
    other.userHandle = device.userHandle
    return loginVerify(
      post('/api/auth/passkeys/login/verify', { credential: forge ? { ...answer, signature: assert(other, options.challenge).signature } : answer }),
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db, env: totpEnv() })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('halted', 'halted', 'halted', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      )
      await tx.query("INSERT INTO user_account (email, display_name) VALUES ('owner@halted.test', 'owner')")
      await tx.query(
        "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = 'halted' AND u.email = 'owner@halted.test'",
      )
    })
    const form = new FormData()
    form.set('email', 'owner@halted.test')
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    const options = await (await registerOptions(post('/api/auth/passkeys/register/options', {}))).json()
    expect((await registerVerify(post('/api/auth/passkeys/register/verify', { credential: attest(device, options) }))).status).toBe(201)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status = 'SUSPENDED' WHERE slug = 'halted'")
    })
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says so only after a valid assertion, and opens no session', async () => {
    const forged = await assertion(true)
    expect(forged.status).toBe(422)
    expect(await forged.text()).not.toContain('suspendedCategory')
    const res = await assertion()
    expect(res.status).toBe(423)
    expect(await res.json()).toEqual({ suspendedCategory: 'UNSPECIFIED' })
    expect(browser.jar.has('admin_session')).toBe(false)
  })
})
