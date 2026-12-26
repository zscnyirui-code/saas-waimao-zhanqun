// Changing roles on the team page and on the members page: an admin manages other members, not their own role.
// Real route handlers, migrations and `admin` database entry. Only the session is supplied.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { PATCH as membersPageRole } from '@/app/api/settings/members-audit/members/[memberId]/route'
import { PATCH as teamPageRole } from '@/app/api/team/members/[memberId]/role/route'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1290000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, ADMIN_2, SALES] = [uid(1), uid(2), uid(11), uid(12), uid(13), uid(14)] as const
const memberId = (user: string) => user.replace('a129', 'b129')
/** ADMIN also belongs to workspace B, with this member row */
const ADMIN_IN_B = 'c1290000-0000-4000-8000-000000000012'

const as = (userId: string) => {
  ctx.session = { tenantId: A, userId }
}
const send = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'PATCH', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const at = (id: string) => ({ params: Promise.resolve({ memberId: id }) })

type Change = (id: string, body: Record<string, unknown>) => Promise<Response>
const PAGES: readonly (readonly [string, Change])[] = [
  ['the team page', (id, body) => teamPageRole(send(`/api/team/members/${id}/role`, body), at(id))],
  ['the members page', (id, body) => membersPageRole(send(`/api/settings/members-audit/members/${id}`, body), at(id))],
]

describe('changing roles as an admin and as the owner', () => {
  let tdb: TestDb

  const platform = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, unknown>>(sql, params)).rows
    })
  /** Every member row of both workspaces, as "role vN" by member id */
  const members = async () =>
    Object.fromEntries(
      (await platform('SELECT id::text AS id, role, version FROM membership WHERE tenant_id = ANY($1::uuid[])', [[A, B]])).map((r) => [
        String(r.id),
        `${r.role} v${r.version}`,
      ]),
    )
  const roleChangesLogged = async () =>
    Number((await platform("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'member.role_updated'", [A]))[0]?.n)

  const START = {
    [memberId(OWNER)]: 'OWNER v1',
    [memberId(ADMIN)]: 'ADMIN v1',
    [memberId(ADMIN_2)]: 'ADMIN v1',
    [memberId(SALES)]: 'SALES v1',
    [ADMIN_IN_B]: 'ADMIN v1',
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, name] of [
      [OWNER, 'Olive Owner'],
      [ADMIN, 'Adam Admin'],
      [ADMIN_2, 'Amy Admin'],
      [SALES, 'Sally Sales'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@t.test`, name])
    }
  }, 120_000)

  beforeEach(async () => {
    await platform('DELETE FROM membership WHERE tenant_id = ANY($1::uuid[])', [[A, B]])
    for (const [id, tenant, user, role] of [
      [memberId(OWNER), A, OWNER, 'OWNER'],
      [memberId(ADMIN), A, ADMIN, 'ADMIN'],
      [memberId(ADMIN_2), A, ADMIN_2, 'ADMIN'],
      [memberId(SALES), A, SALES, 'SALES'],
      [ADMIN_IN_B, B, ADMIN, 'ADMIN'],
    ] as const) {
      await platform("INSERT INTO membership (id, tenant_id, user_id, role, status, version) VALUES ($1, $2, $3, $4, 'ACTIVE', 1)", [id, tenant, user, role])
    }
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe.each(PAGES)('%s', (_page, change) => {
    it.each([
      ['member id', 'finance', memberId(ADMIN)],
      ['user id', 'finance', ADMIN],
      ['member id', 'editor', memberId(ADMIN)],
      ['user id', 'editor', ADMIN],
    ])('an admin does not change their own role (by %s, to %s)', async (_by, role, id) => {
      as(ADMIN)
      const logged = await roleChangesLogged()
      const res = await change(id, { role, expectedVersion: 1 })
      const body = await res.json()
      expect(await members()).toEqual(START)
      expect(res.status).toBe(403)
      expect(body).toMatchObject({ code: 'forbidden' })
      expect(await roleChangesLogged()).toBe(logged)
    })

    it.each([
      ['a sales member an editor', SALES, 'editor', 'EDITOR'],
      ['a sales member an admin', SALES, 'admin', 'ADMIN'],
      ['another admin a viewer', ADMIN_2, 'viewer', 'VIEWER'],
    ])('an admin makes %s', async (_name, user, role, stored) => {
      as(ADMIN)
      const logged = await roleChangesLogged()
      const res = await change(memberId(user), { role, expectedVersion: 1 })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ member: { id: memberId(user), version: 2 } })
      expect(await members()).toEqual({ ...START, [memberId(user)]: `${stored} v2` })
      expect(await roleChangesLogged()).toBe(logged + 1)
    })

    it('an admin does not reach their member row in another workspace', async () => {
      as(ADMIN)
      const res = await change(ADMIN_IN_B, { role: 'editor' })
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ code: 'not_found' })
      expect(await members()).toEqual(START)
    })

    it('the owner changes an admin, and as the only owner keeps their own role', async () => {
      as(OWNER)
      const own = await change(OWNER, { role: 'admin' })
      expect(own.status).toBe(409)
      expect(await own.json()).toMatchObject({ code: 'LAST_OWNER_LOCKOUT' })
      expect(await members()).toEqual(START)
      const res = await change(ADMIN, { role: 'finance', expectedVersion: 1 })
      expect(res.status).toBe(200)
      expect(await members()).toEqual({ ...START, [memberId(ADMIN)]: 'FINANCE v2' })
    })
  })
})
