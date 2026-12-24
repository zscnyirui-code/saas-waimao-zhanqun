// /settings/devices and /settings/security-diagnostics: real sign-ins, the real `admin` database entry and the real /api/auth handlers.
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

import { GET as passkeys } from '@/app/api/auth/passkeys/route'
import { DELETE as signOutOne } from '@/app/api/auth/sessions/[sessionId]/route'
import { DELETE as signOutSelf } from '@/app/api/auth/sessions/current/route'
import { GET as listSessions, DELETE as signOutOthers } from '@/app/api/auth/sessions/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { normalizeSessionsPayload } from '@/app/settings/devices/devices-passkeys-model'
import { configureAdminAuthBackend } from '@/server/auth'
import { currentSession } from '@/server/session'

const ORIGIN = 'https://admin.neutral-host.test'
const LAPTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
type Device = Map<string, string>

describe('device sessions behind the settings pages', () => {
  let tdb: TestDb
  let laptop: Device
  let phone: Device
  let tablet: Device
  let colleague: Device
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
  const list = async (device: Device) => {
    use(device)
    const res = await listSessions()
    expect(res.status).toBe(200)
    const parsed = normalizeSessionsPayload(await res.json())
    if (!parsed.ok) throw new Error('unreadable payload')
    return parsed.sessions
  }
  const del = (path: string, origin = ORIGIN) => new Request(`${ORIGIN}${path}`, { method: 'DELETE', headers: { origin } })
  const one = (id: string, origin?: string) => signOutOne(del(`/api/auth/sessions/${id}`, origin), { params: Promise.resolve({ sessionId: id }) })
  const others = () => signOutOthers(del('/api/auth/sessions?scope=others'))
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
    laptop = await signIn('owner@acme.test', LAPTOP)
    phone = await signIn('owner@acme.test', PHONE)
    tablet = await signIn('owner@acme.test', LAPTOP)
    colleague = await signIn('colleague@acme.test', LAPTOP)
    outsider = await signIn('owner@other.test', LAPTOP)
  }, 120_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('lists the person’s own devices only and signs one of them out for real', async () => {
    const seen = await list(laptop)
    expect(seen).toHaveLength(3)
    expect(seen.filter((s) => s.isCurrent)).toHaveLength(1)
    const onPhone = seen.find((s) => s.os.startsWith('iOS'))
    expect(onPhone?.region).toBe('203.0.113.7')
    expect(await list(colleague)).toHaveLength(1)
    expect(await list(outsider)).toHaveLength(1)

    const id = onPhone?.targetId ?? ''
    for (const stranger of [colleague, outsider]) {
      use(stranger)
      expect((await one(id)).status).toBe(404)
      expect((await others()).status).toBe(200)
    }
    use(laptop)
    expect((await one(id, 'https://evil.test')).status).toBe(403)
    expect(await signedIn(phone)).toBe(true)

    use(laptop)
    expect((await one(id)).status).toBe(200)
    expect(await signedIn(phone)).toBe(false)
    expect(await list(laptop)).toHaveLength(2)
  })

  it('signs out all the others, keeping the current device', async () => {
    use(laptop)
    expect((await signOutOthers(del('/api/auth/sessions'))).status).toBe(400)
    expect((await others()).status).toBe(200)
    expect(await signedIn(tablet)).toBe(false)
    expect(await signedIn(laptop)).toBe(true)
    expect(await signedIn(colleague)).toBe(true)
    expect(await signedIn(outsider)).toBe(true)
    expect(await list(laptop)).toHaveLength(1)
  })

  it('ends the current session and reports passkeys as not implemented', async () => {
    use(outsider)
    expect((await passkeys()).status).toBe(501)
    const stolen = new Map(outsider)
    use(outsider)
    expect((await signOutSelf(del('/api/auth/sessions/current'))).status).toBe(200)
    expect(outsider.size).toBe(0)
    expect(await signedIn(stolen)).toBe(false)
  })
})
