// Page item #111 /settings/security: real sign-ins on several devices, the real `admin` database entry and real handlers.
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

import { DELETE as signOutDevice } from '@/app/api/account/sessions/[sessionId]/route'
import { GET as listDevices } from '@/app/api/account/sessions/route'
import { DELETE as removeMember } from '@/app/api/members/[memberId]/route'
import { GET as listMembers } from '@/app/api/members/route'
import { GET as permissionMatrix } from '@/app/api/permissions/matrix/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeAccountSessionsPayload, normalizePermissionMatrixPayload, normalizeSecurityMembersPayload } from '@/app/settings/security/roles-devices-model'
import { configureAdminAuthBackend } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const LAPTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
type Device = Map<string, string>
type SessionsBody = { sessions: { id: string; isCurrent: boolean; userAgent: string | null }[]; loginEvents: { event: string }[] }

describe('#111 security settings', () => {
  let tdb: TestDb
  let laptop: Device
  let phone: Device
  let sales: Device
  let outsider: Device

  const use = (device: Device) => {
    browser.jar = device
  }
  const signIn = async (email: string, userAgent: string): Promise<Device> => {
    const device: Device = new Map()
    use(device)
    browser.headers = new Headers({ 'user-agent': userAgent, 'x-forwarded-for': '203.0.113.7' })
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return device
  }
  const devices = async (device: Device) => {
    use(device)
    const res = await listDevices()
    expect(res.status).toBe(200)
    return (await res.json()) as SessionsBody
  }
  const del = (path: string) => new Request(`${ORIGIN}${path}`, { method: 'DELETE', headers: { origin: ORIGIN } })
  const signOut = (id: string) => signOutDevice(del(`/api/account/sessions/${id}`), { params: Promise.resolve({ sessionId: id }) })
  const remove = (id: string) => removeMember(del(`/api/members/${id}`), { params: Promise.resolve({ memberId: id }) })
  const signedIn = async (device: Device) => {
    use(device)
    return (await currentSession()) !== null
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const people = [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
      ] as const
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      }
      for (const [slug, email, role] of people) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    laptop = await signIn('owner@acme.test', LAPTOP)
    phone = await signIn('owner@acme.test', PHONE)
    sales = await signIn('sales@acme.test', LAPTOP)
    outsider = await signIn('owner@other.test', LAPTOP)
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('lists only the person’s own real devices and sign-ins', async () => {
    const body = await devices(laptop)
    expect(body.sessions).toHaveLength(2)
    expect(body.sessions.find((s) => s.isCurrent)?.userAgent).toBe(LAPTOP)
    expect(body.sessions.find((s) => !s.isCurrent)?.userAgent).toBe(PHONE)
    expect(body.loginEvents.filter((e) => e.event === 'LOGIN')).toHaveLength(2)

    const shown = normalizeAccountSessionsPayload(body)
    expect(shown.ok && shown.sessions.map((s) => s.formFactor)).toEqual(['DESKTOP', 'MOBILE'])
    expect((await devices(outsider)).sessions).toHaveLength(1)
    expect((await devices(sales)).sessions).toHaveLength(1)
  })

  it('nobody else can sign the device out; its owner can, and only that device stops working', async () => {
    const other = (await devices(laptop)).sessions.find((s) => !s.isCurrent) as { id: string }
    for (const device of [outsider, sales]) {
      use(device)
      expect((await signOut(other.id)).status).toBe(404)
    }
    expect(await signedIn(phone)).toBe(true)

    use(laptop)
    expect((await signOut(other.id)).status).toBe(200)
    expect(await signedIn(phone)).toBe(false)
    expect(await signedIn(laptop)).toBe(true)
    const after = await devices(laptop)
    expect(after.sessions.map((s) => s.isCurrent)).toEqual([true])
    expect(after.loginEvents[0]?.event).toBe('SESSION_REVOKED')
  })

  it('an owner removes a member who then loses access; another workspace cannot', async () => {
    use(laptop)
    const team = normalizeSecurityMembersPayload(await (await listMembers()).json())
    const target = team.ok ? team.members.find((m) => m.role === 'SALES') : undefined
    expect(target?.lastLoginAt).toBeTruthy()

    use(outsider)
    expect((await remove(target?.targetId ?? '')).status).toBe(404)
    expect(await signedIn(sales)).toBe(true)
    use(laptop)
    expect((await remove(target?.targetId ?? '')).status).toBe(200)
    expect(await signedIn(sales)).toBe(false)
  })

  it('serves the permission matrix to signed-in people only', async () => {
    use(laptop)
    expect(normalizePermissionMatrixPayload(await (await permissionMatrix()).json()).ok).toBe(true)
    use(new Map())
    expect((await permissionMatrix()).status).toBe(401)
    expect((await listDevices()).status).toBe(401)
  })
})
