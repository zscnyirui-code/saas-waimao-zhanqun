// I3-01: turning two-step verification on or off and adding or removing a passkey appears in the workspace's own audit log.
// Real sign-in actions, route handlers, migrations and `admin` database entry; only the clock and the cookie jar are controlled.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { inspect } from 'node:util'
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

import { DELETE as turnOff, GET as twoFactorStatus } from '@/app/api/account/2fa/route'
import { POST as confirm } from '@/app/api/account/2fa/totp/confirm/route'
import { POST as enroll } from '@/app/api/account/2fa/totp/enroll/route'
import { GET as auditEvents } from '@/app/api/audit/events/route'
import { DELETE as removePasskey } from '@/app/api/auth/passkeys/[credentialId]/route'
import { POST as passkeyOptions } from '@/app/api/auth/passkeys/register/options/route'
import { POST as passkeyVerify } from '@/app/api/auth/passkeys/register/verify/route'
import { POST as switchOrg } from '@/app/api/auth/switch-org/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { toOrgShortCode } from '@/app/settings/switch-org/org-switch-model'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const HOST = 'admin.neutral-host.test'
const ACTIONS = ['auth.two_factor_enabled', 'auth.two_factor_disabled', 'auth.passkey_added', 'auth.passkey_removed']

type Jar = Map<string, string>
interface AuditRow {
  action: string
  actorEmail: string | null
  targetType: string
}

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url')
const head = (major: number, n: number) =>
  n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255])
const cbor = (value: unknown): Buffer => {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string') return Buffer.concat([head(3, value.length), Buffer.from(value)])
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value])
  const entries = [...(value as Map<unknown, unknown>)]
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])])
}

/** What a software authenticator returns when asked to create a passkey */
function newPasskey(challenge: string) {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const id = randomBytes(32)
  const cose = new Map<number, unknown>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(jwk.x ?? '', 'base64url')],
    [-3, Buffer.from(jwk.y ?? '', 'base64url')],
  ])
  const authData = Buffer.concat([
    createHash('sha256').update(HOST).digest(),
    Buffer.from([0x45]),
    Buffer.alloc(4),
    Buffer.alloc(16),
    Buffer.from([0, id.length]),
    id,
    cbor(cose),
  ])
  return {
    id: b64(id),
    clientDataJSON: b64(JSON.stringify({ type: 'webauthn.create', challenge, origin: ORIGIN })),
    attestationObject: b64(
      cbor(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      ),
    ),
  }
}

describe('I3-01 sign-in protection changes in the merchant audit log', () => {
  let tdb: TestDb
  let owner: Jar
  let sales: Jar
  let outsider: Jar
  let key = ''

  const signIn = async (email: string): Promise<Jar> => {
    const jar: Jar = new Map()
    browser.jar = jar
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return jar
  }
  const request = (method: string, path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  /** The protection changes one workspace sees under the page's "Authentication" filter, oldest first */
  const seenBy = async (jar: Jar): Promise<string[]> => {
    browser.jar = jar
    const res = await auditEvents(new Request(`${ORIGIN}/api/audit/events?category=AUTH`))
    expect(res.status).toBe(200)
    const rows = ((await res.json()) as { events: AuditRow[] }).events
    return rows
      .filter((row) => ACTIONS.includes(row.action))
      .map((row) => `${row.action} ${row.actorEmail}`)
      .reverse()
  }
  const nextCode = () => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(key, Date.now())
  }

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
      for (const slug of ['protect-a', 'protect-b']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      }
      for (const [slug, email, role] of [
        ['protect-a', 'owner@protect-a.test', 'OWNER'],
        ['protect-a', 'sales@protect-a.test', 'SALES'],
        ['protect-b', 'owner@protect-b.test', 'OWNER'],
      ]) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    owner = await signIn('owner@protect-a.test')
    sales = await signIn('sales@protect-a.test')
    outsider = await signIn('owner@protect-b.test')
  }, 180_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  it('shows the owner that a member turned two-step verification on and off, once each', async () => {
    browser.jar = sales
    key = ((await (await enroll(request('POST', '/api/account/2fa/totp/enroll', {}))).json()) as { manualKey: string }).manualKey
    // An unfinished setup protects nothing yet, so it is not a change
    expect(await seenBy(owner)).toEqual([])

    browser.jar = sales
    const on = nextCode()
    expect((await confirm(request('POST', '/api/account/2fa/totp/confirm', { code: on }))).status).toBe(200)
    expect((await confirm(request('POST', '/api/account/2fa/totp/confirm', { code: on }))).status).toBe(409)
    expect(await seenBy(owner)).toEqual(['auth.two_factor_enabled sales@protect-a.test'])

    browser.jar = sales
    const off = nextCode()
    expect((await turnOff(request('DELETE', '/api/account/2fa', { code: off === '000000' ? '111111' : '000000' }))).status).toBe(401)
    // A refused attempt changed nothing
    expect(await seenBy(owner)).toEqual(['auth.two_factor_enabled sales@protect-a.test'])
    browser.jar = sales
    expect((await turnOff(request('DELETE', '/api/account/2fa', { code: off }))).status).toBe(200)
    expect((await turnOff(request('DELETE', '/api/account/2fa', { code: off }))).status).not.toBe(200)
    expect(await seenBy(owner)).toEqual(['auth.two_factor_enabled sales@protect-a.test', 'auth.two_factor_disabled sales@protect-a.test'])
  })

  it('shows a passkey being added and removed, once each', async () => {
    const before = await seenBy(owner)
    // seenBy leaves the owner's browser active
    const started = await passkeyOptions(request('POST', '/api/auth/passkeys/register/options', {}))
    expect(started.status).toBe(200)
    const credential = newPasskey(((await started.json()) as { challenge: string }).challenge)
    const body = { nickname: 'Office laptop', credential }
    const added = await passkeyVerify(request('POST', '/api/auth/passkeys/register/verify', body))
    expect(added.ok, await added.clone().text()).toBe(true)
    expect((await passkeyVerify(request('POST', '/api/auth/passkeys/register/verify', body))).ok).toBe(false)
    expect((await seenBy(owner)).slice(before.length)).toEqual(['auth.passkey_added owner@protect-a.test'])

    const remove = () =>
      removePasskey(request('DELETE', `/api/auth/passkeys/${credential.id}`, {}), { params: Promise.resolve({ credentialId: credential.id }) })
    expect((await remove()).status).toBe(200)
    expect((await remove()).status).toBe(404)
    expect((await seenBy(owner)).slice(before.length)).toEqual(['auth.passkey_added owner@protect-a.test', 'auth.passkey_removed owner@protect-a.test'])
  })

  it('keeps the entries from other workspaces and from members who may not read the log, and stores no secret', async () => {
    // Without the entries themselves this check would pass on an empty log
    expect((await seenBy(owner)).length).toBeGreaterThan(0)
    expect(await seenBy(outsider)).toEqual([])
    browser.jar = sales
    expect((await auditEvents(new Request(`${ORIGIN}/api/audit/events?category=AUTH`))).status).toBe(403)
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ row: string }>('SELECT to_jsonb(a)::text AS row FROM audit_log a')).rows.map((r) => r.row).join('\n')
    })
    expect(stored).not.toContain(key)
  })

  /** Runs as the platform; for fixtures and for reading what was stored in every workspace */
  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const addPerson = async (email: string): Promise<string> =>
    (await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email]))[0]?.id ?? ''
  const addWorkspace = async (slug: string): Promise<string> =>
    (
      await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
        [slug],
      )
    )[0]?.id ?? ''
  const join = (tenantId: string, userId: string, role: string) =>
    sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
  /** Which workspaces hold which entries about this person, as "workspace action" */
  const entriesAbout = async (userId: string): Promise<string[]> =>
    (
      await sql<{ entry: string }>(
        "SELECT coalesce(t.slug, '-') || ' ' || a.action AS entry FROM audit_log a LEFT JOIN tenant t ON t.id = a.tenant_id WHERE a.actor_id = $1 AND a.action = ANY($2::text[])",
        [userId, ACTIONS],
      )
    )
      .map((row) => row.entry)
      .sort()
  /** Everything free-form that was stored with those entries, without ids and times */
  const storedText = async (userId: string): Promise<string> =>
    JSON.stringify(
      await sql(
        "SELECT to_jsonb(a) - ARRAY['id', 'tenant_id', 'actor_id', 'target_id', 'request_id', 'created_at'] AS stored FROM audit_log a WHERE actor_id = $1 AND action = ANY($2::text[])",
        [userId, ACTIONS],
      ),
    )
  const addPasskey = async (nickname: string, code?: string) => {
    const started = await passkeyOptions(request('POST', '/api/auth/passkeys/register/options', code ? { code } : {}))
    expect(started.status).toBe(200)
    const credential = newPasskey(((await started.json()) as { challenge: string }).challenge)
    return { id: credential.id, res: await passkeyVerify(request('POST', '/api/auth/passkeys/register/verify', { nickname, credential })) }
  }
  const dropPasskey = (id: string) => removePasskey(request('DELETE', `/api/auth/passkeys/${id}`, {}), { params: Promise.resolve({ credentialId: id }) })
  const startTotp = async () => ((await (await enroll(request('POST', '/api/account/2fa/totp/enroll', {}))).json()) as { manualKey: string }).manualKey

  it('tells every workspace where the person is an active member, whichever one is open, and no other', async () => {
    const person = await addPerson('consultant@multi.test')
    const ids = new Map<string, string>()
    for (const slug of ['multi-home', 'multi-second', 'multi-client', 'multi-suspended', 'multi-ended', 'multi-never']) ids.set(slug, await addWorkspace(slug))
    const at = (slug: string) => ids.get(slug) ?? ''
    await join(at('multi-home'), person, 'OWNER')
    const secondOwner = await addPerson('owner@multi-second.test')
    await join(at('multi-second'), secondOwner, 'OWNER')
    await join(at('multi-second'), person, 'VIEWER')
    await join(at('multi-suspended'), person, 'ADMIN')
    await sql("UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2", [at('multi-suspended'), person])
    await join(at('multi-ended'), person, 'ADMIN')
    await sql('DELETE FROM membership WHERE tenant_id = $1 AND user_id = $2', [at('multi-ended'), person])
    // The agency's access to a client comes from the client's grant, accepted by the agency user
    const [link] = await sql<{ id: string }>(
      `INSERT INTO partner_agency_link (tenant_id, agency_name, agency_contact_email, access_scope, status)
       VALUES ($1, 'Multi Agency', 'consultant@multi.test', 'CONTENT_ONLY', 'PENDING') RETURNING id::text AS id`,
      [at('multi-client')],
    )
    const db = createEntryDb(tdb.appDriver, 'admin')
    await db.asAuth({ userId: person }, (tx) => tx.query('SELECT a2_agency_accept($1::uuid)', [link?.id]))

    const everywhere = (...actions: string[]) =>
      actions.flatMap((action) => ['multi-client', 'multi-home', 'multi-second'].map((slug) => `${slug} ${action}`)).sort()
    const jar = await signIn('consultant@multi.test')
    const open = async (slug: string) => {
      browser.jar = jar
      const res = await switchOrg(request('POST', '/api/auth/switch-org', { targetOrgCode: toOrgShortCode(at(slug)) }))
      expect(res.status, `open ${slug}`).toBe(200)
    }

    await open('multi-home')
    const passkey = await addPasskey('Kitchen tablet')
    expect(passkey.res.status).toBe(201)
    expect(await entriesAbout(person)).toEqual(everywhere('auth.passkey_added'))

    await open('multi-second')
    expect((await dropPasskey(passkey.id)).status).toBe(200)
    expect(await entriesAbout(person)).toEqual(everywhere('auth.passkey_added', 'auth.passkey_removed'))

    await open('multi-client')
    key = await startTotp()
    const on = nextCode()
    const confirmed = await confirm(request('POST', '/api/account/2fa/totp/confirm', { code: on }))
    expect(confirmed.status).toBe(200)
    const { recoveryCodes } = (await confirmed.json()) as { recoveryCodes: string[] }
    expect(recoveryCodes.length).toBeGreaterThan(0)
    expect(await entriesAbout(person)).toEqual(everywhere('auth.passkey_added', 'auth.passkey_removed', 'auth.two_factor_enabled'))

    await open('multi-home')
    const off = nextCode()
    expect((await turnOff(request('DELETE', '/api/account/2fa', { code: off }))).status).toBe(200)
    // Sending the same request again changes nothing, so it adds nothing
    expect((await turnOff(request('DELETE', '/api/account/2fa', { code: off }))).status).not.toBe(200)
    expect(await entriesAbout(person)).toEqual(everywhere(...ACTIONS))

    const text = await storedText(person)
    for (const secret of [key, on, off, ...recoveryCodes, 'Kitchen tablet', passkey.id]) expect(text).not.toContain(secret)

    // The other workspace's owner reads it on the audit page, as that person's doing
    expect((await seenBy(await signIn('owner@multi-second.test'))).sort()).toEqual(ACTIONS.map((action) => `${action} consultant@multi.test`).sort())
  }, 60_000)

  it('keeps the change and still shows the recovery codes when the entries cannot be written, and logs that on the server', async () => {
    const person = await addPerson('owner@log-down.test')
    await join(await addWorkspace('log-down'), person, 'OWNER')
    const jar = await signIn('owner@log-down.test')
    await tdb.admin.exec(`
      CREATE FUNCTION test_audit_log_down() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit log is down (test)'; END $$;
      CREATE TRIGGER test_audit_log_down BEFORE INSERT ON audit_log FOR EACH ROW WHEN (NEW.action LIKE 'auth.%') EXECUTE FUNCTION test_audit_log_down();`)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const output = () => logged.mock.calls.map((args) => args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 5 }))).join(' ')).join('\n')
    /** The failure of the last change is on the server log; the next change starts from an empty one */
    const expectLogged = (secrets: string[]) => {
      expect(output()).toContain('audit log is down (test)')
      for (const secret of secrets) expect(output()).not.toContain(secret)
      logged.mockClear()
    }
    const status = async () => (await (await twoFactorStatus()).json()) as { enabled: boolean; recoveryCodesRemaining: number }
    try {
      browser.jar = jar
      const passkey = await addPasskey('Spare phone')
      expect(passkey.res.status).toBe(201)
      expect(((await passkey.res.json()) as { passkey: { id: string } }).passkey.id).toBe(passkey.id)
      expectLogged(['Spare phone', passkey.id])

      expect((await dropPasskey(passkey.id)).status).toBe(200)
      expect((await dropPasskey(passkey.id)).status).toBe(404)
      expectLogged([passkey.id])

      key = await startTotp()
      const confirmed = await confirm(request('POST', '/api/account/2fa/totp/confirm', { code: nextCode() }))
      expect(confirmed.status).toBe(200)
      const { recoveryCodes } = (await confirmed.json()) as { recoveryCodes: string[] }
      expect(recoveryCodes.length).toBeGreaterThan(0)
      expect(await status()).toMatchObject({ enabled: true, recoveryCodesRemaining: recoveryCodes.length })
      expectLogged([key, ...recoveryCodes])

      // The codes on the screen are the real ones: one of them turns the protection off again
      expect((await turnOff(request('DELETE', '/api/account/2fa', { code: recoveryCodes[0] }))).status).toBe(200)
      expect((await status()).enabled).toBe(false)
      expectLogged(recoveryCodes)
      expect(await entriesAbout(person)).toEqual([])
    } finally {
      logged.mockRestore()
      await tdb.admin.exec('DROP TRIGGER test_audit_log_down ON audit_log; DROP FUNCTION test_audit_log_down();')
    }
  }, 60_000)
})
