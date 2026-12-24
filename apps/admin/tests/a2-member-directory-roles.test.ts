// A2-03 / A2-09 on /settings/members, /settings/members-audit and /team/roles-invite: invitee addresses and colleagues'
// sign-in times are member management (PERMISSION_MATRIX member.manage). Real migrations, `admin` entry, real routes.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET as invitesGet } from '@/app/api/members/invites/route'
import { GET as membersGet } from '@/app/api/members/route'
import { GET as auditGet } from '@/app/api/settings/members-audit/route'
import { GET as rolesInviteGet } from '@/app/api/team/roles-invite/route'

const TENANT_A = 'a1000000-0000-4000-8000-000000000001'
const TENANT_B = 'b2000000-0000-4000-8000-000000000002'
const users = { OWNER: '1', ADMIN: '2', EDITOR: '3', SALES: '4', FINANCE: '5', VIEWER: '6' } as const
const id = (n: string) => `a1000000-0000-4000-8000-00000000001${n}`
const OWNER_B = 'b2000000-0000-4000-8000-000000000011'
const INVITEE = 'new.hire@candidate.test'

let tdb: TestDb

const read = async (userId: string, tenantId = TENANT_A) => {
  mocks.session.mockResolvedValue({ tenantId, userId })
  const [members, invites, team, audit] = await Promise.all(
    [membersGet, invitesGet, rolesInviteGet, auditGet].map(async (get) => (await get()).text()),
  )
  const parsed = JSON.parse(members as string) as { activeSeats: number; members: { email: string; lastLoginAt: string | null }[] }
  return { ...parsed, everything: [members, invites, team, audit].join('\n') }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://test')
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [TENANT_A, 'acme'],
      [TENANT_B, 'bravo'],
    ]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [role, n] of Object.entries(users)) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id(n), `${role.toLowerCase()}@acme.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [TENANT_A, id(n), role])
    }
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@bravo.test', 'B')", [OWNER_B])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT_B, OWNER_B])
    await tx.query("INSERT INTO login_event (user_id, app, event) VALUES ($1, 'ADMIN', 'LOGIN')", [id(users.OWNER)])
    await tx.query(
      `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'SALES', sha256('t'), $3, now() + interval '1 day')`,
      [TENANT_A, INVITEE, id(users.OWNER)],
    )
  })
}, 90_000)

afterAll(() => tdb?.close())

describe('member directory by role', () => {
  it.each(['OWNER', 'ADMIN'] as const)('%s sees pending invitations and sign-in times', async (role) => {
    const view = await read(id(users[role]))
    expect(view.everything).toContain(INVITEE)
    expect(view.members.find((m) => m.email === 'owner@acme.test')?.lastLoginAt).toBeTruthy()
  })

  it.each(['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const)('%s sees no invitee address and no sign-in time of others', async (role) => {
    const view = await read(id(users[role]))
    expect(view.everything).not.toContain(INVITEE)
    expect(view.members.filter((m) => m.lastLoginAt)).toEqual([])
    expect(view.activeSeats).toBe(6)
  })

  it('another workspace sees nothing of this one', async () => {
    const view = await read(OWNER_B, TENANT_B)
    expect(view.everything).not.toContain('acme.test')
    expect(view.everything).not.toContain(INVITEE)
  })
})
