// @vitest-environment node
// Batch 45: a removed member gets access back through "Restore access"; an invitation to them stays refused and says so.
// Real handlers, migrations, sign-in and sessions.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

import { POST as restore } from '@/app/api/team/members/[memberId]/restore/route'
import { completeEmailLogin, configureAdminAuthBackend, readSession, startEmailLogin } from '@/server/auth'
import { createTeamInvitationInDb, loadMembersDirectoryApiPayloadFromDb, offboardMemberInDb } from '@/server/team-members-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const EMAIL = 'editor@b45.example'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
let owner: Member = { tenantId: '', userId: '' }
let admin: Member = { tenantId: '', userId: '' }
let viewer: Member = { tenantId: '', userId: '' }
const codes = new Map<string, string>()

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.db.asPlatform({ staffId: randomUUID(), reason: 'test' }, async (tx) => (await tx.query<T>(sql, params)).rows)
const entry = () => createEntryDb(tdb.appDriver, 'admin')
const signIn = async (email: string) => {
  const { challengeId } = await startEmailLogin(email)
  return completeEmailLogin(challengeId, codes.get(challengeId) ?? '')
}
const addMember = async (email: string, role: string) => {
  const userId = randomUUID()
  await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [userId, email, role])
  await platform('INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)', [owner.tenantId, userId, role])
  return { tenantId: owner.tenantId, userId }
}
const row = async (member: Member) =>
  (
    await platform<{ id: string; role: string; status: string; version: number }>(
      'SELECT id, role, status, version FROM membership WHERE tenant_id = $1 AND user_id = $2',
      [member.tenantId, member.userId],
    )
  )[0] as { id: string; role: string; status: string; version: number }
const may = async (member: Member, permission: string) =>
  entry().asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ ok: boolean }>("SELECT app_member_can(app_tenant_id(), $1, 'write') AS ok", [permission])
    return res.rows[0]?.ok
  })
const askRestore = async (as: Member, target: Member, body: Record<string, unknown>) => {
  who.session = as
  const id = (await row(target)).id
  const res = await restore(
    new Request(`${ORIGIN}/api/team/members/${id}/restore`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ memberId: id }) },
  )
  return { status: res.status, ...((await res.json()) as { code?: string }) }
}
const remove = async (target: Member) => {
  const departing = await row(target)
  const gone = await offboardMemberInDb(entry(), owner, departing.id, {
    assigneeMemberId: (await row(owner)).id,
    expectedVersion: departing.version,
    preserveFirstResponseDeadline: true,
  })
  expect(gone.ok).toBe(true)
}

let editor: Member = { tenantId: '', userId: '' }

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(entry())
  const made = await tdb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@b45.example', 'b45', 'b45', 'lighting', 'en', NULL)",
    )
    return res.rows[0] as { out_tenant_id: string; out_user_id: string }
  })
  owner = { tenantId: made.out_tenant_id, userId: made.out_user_id }
  editor = await addMember(EMAIL, 'EDITOR')
  admin = await addMember('admin@b45.example', 'ADMIN')
  viewer = await addMember('viewer@b45.example', 'VIEWER')
  await platform("INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, 'site.publish', $3)", [
    owner.tenantId,
    (await row(editor)).id,
    owner.userId,
  ])
  configureAdminAuthBackend({ db: tdb.db, otpDeliverer: ({ challengeId, code }) => void codes.set(challengeId, code) })
}, 120_000)

afterAll(async () => {
  configureAdminAuthBackend(null)
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('restoring a removed member', () => {
  it('gives the chosen role on the same row and nothing of the old membership', async () => {
    const old = await signIn(EMAIL)
    expect(await may(editor, 'site.publish')).toBe(true)
    const inquiry = randomUUID()
    await platform(
      "INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, assignee_id) VALUES ($1, $2, 'WEB_FORM', 'B', 'b@buyer.example', 'hello', $3)",
      [inquiry, owner.tenantId, editor.userId],
    )
    await remove(editor)

    expect(await createTeamInvitationInDb(entry(), owner, { email: EMAIL, role: 'sales' })).toMatchObject({
      ok: false,
      status: 409,
      code: 'MEMBER_REMOVED',
    })

    // only those who manage members, never to owner, never somebody who is still active
    expect(await askRestore(viewer, editor, { role: 'sales' })).toMatchObject({ status: 403 })
    expect(await askRestore(owner, editor, { role: 'owner' })).toMatchObject({ status: 403 })
    expect(await askRestore(owner, viewer, { role: 'sales' })).toMatchObject({ status: 409, code: 'NOT_REMOVED' })
    expect(await row(editor)).toMatchObject({ status: 'SUSPENDED', role: 'EDITOR' })

    expect(await askRestore(admin, editor, { role: 'sales', expectedVersion: (await row(editor)).version })).toMatchObject({ status: 200 })
    expect(await row(editor)).toMatchObject({ role: 'SALES', status: 'ACTIVE' })
    expect(await may(editor, 'site.publish')).toBe(false)
    expect(await may(editor, 'inquiry.reply')).toBe(true)
    expect(await readSession(old?.token)).toBeNull()
    expect(await signIn(EMAIL)).toMatchObject({ tenantId: owner.tenantId, userId: editor.userId })
    expect(await platform('SELECT assignee_id FROM inquiry WHERE id = $1', [inquiry])).toEqual([{ assignee_id: owner.userId }])
    const directory = await loadMembersDirectoryApiPayloadFromDb(entry(), owner)
    expect(directory?.activeSeats).toBe(4)
    expect((directory?.members ?? []).filter((m) => m.email === EMAIL).map((m) => [m.status, m.role])).toEqual([['ACTIVE', 'SALES']])
    expect(await platform("SELECT actor_id, metadata->>'role' AS role FROM audit_log WHERE action = 'member.restored'")).toEqual([
      { actor_id: admin.userId, role: 'SALES' },
    ])
  }, 60_000)

  it('counts members and open invitations against the seats', async () => {
    await remove(editor)
    expect(await createTeamInvitationInDb(entry(), owner, { email: 'new@b45.example', role: 'sales' })).toMatchObject({ ok: true })
    await platform('UPDATE tenant SET free_limit_members = 4 WHERE id = $1', [owner.tenantId])
    expect(await askRestore(owner, editor, { role: 'sales' })).toMatchObject({ status: 409, code: 'SEAT_LIMIT_REACHED' })
    await platform('UPDATE tenant SET free_limit_members = 5 WHERE id = $1', [owner.tenantId])
    expect(await askRestore(owner, editor, { role: 'sales' })).toMatchObject({ status: 200 })
  }, 60_000)

  // removal locks the membership row and then the tenant, so restoring somebody still active must not take the tenant lock
  it('answers a stale page about an active member without locking the tenant', async () => {
    const statements: string[] = []
    const real = entry()
    who.getDb.mockResolvedValueOnce({
      ...real,
      asTenant: ((context, run) =>
        real.asTenant(context, (tx) =>
          run({
            ...tx,
            query: ((sql, params) => {
              statements.push(sql)
              return tx.query(sql, params)
            }) as typeof tx.query,
          }),
        )) as typeof real.asTenant,
    })
    expect(await askRestore(owner, viewer, { role: 'sales' })).toMatchObject({ status: 409, code: 'NOT_REMOVED' })
    expect(statements.length).toBeGreaterThan(0)
    expect(statements.filter((sql) => /FROM tenant\b[\s\S]*FOR UPDATE/.test(sql))).toEqual([])
  })
})
