// Batch 43 seats: a default workspace has ten member seats everywhere (R-061), also when an invitation is accepted, and
// open invitations count on the owner's page.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTeamInvitationInDb, resendTeamInvitationInDb } from '@/server/team-members-pg'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let t: TestDb
let n = 0

beforeAll(async () => {
  t = await createTestDb()
  // fixtures and read-backs go in as the table owner; the functions and the console still run under row security
  for (const table of ['user_account', 'member_invite', 'membership', 'tenant']) await t.admin.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`)
}, 120_000)
afterAll(async () => {
  await t.close()
})

async function workspace(limit: number | null = null) {
  n += 1
  const email = `owner${n}@seats.example`
  const row = await t.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      email,
      'Seat Co',
      `seats${n}`,
      'lighting',
      'en',
    ])
    return res.rows[0] as { out_tenant_id: string; out_user_id: string }
  })
  if (limit !== null) await t.admin.query('UPDATE tenant SET free_limit_members = $2 WHERE id = $1', [row.out_tenant_id, limit])
  return { tenantId: row.out_tenant_id, userId: row.out_user_id }
}
type Workspace = Awaited<ReturnType<typeof workspace>>

/** An open invitation and the account it is for; written directly so that the accept function alone decides. */
async function invited(ws: Workspace) {
  n += 1
  const email = `p${n}@seats.example`
  const hash = createHash('sha256').update(email).digest()
  const userId = (await t.admin.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ($1, 'P') RETURNING id", [email])).rows[0]
    ?.id as string
  await t.admin.query(
    "INSERT INTO member_invite (tenant_id, email, role, token_hash, expires_at, invited_by) VALUES ($1, $2, 'SALES', $3, now() + interval '7 days', $4)",
    [ws.tenantId, email, hash, ws.userId],
  )
  return { userId, hash }
}

const accept = (p: { userId: string; hash: Buffer }) =>
  t.db.asAuth({ userId: p.userId }, async (tx) => {
    const res = await tx.query<{ r: { ok: boolean; state: string } }>('SELECT a2_accept_member_invite_by_token($1::bytea) AS r', [p.hash])
    return res.rows[0]?.r as { ok: boolean; state: string }
  })

const seatLimit = (p: { userId: string; hash: Buffer }) =>
  t.db.asAuth({ userId: p.userId }, async (tx) => {
    const res = await tx.query<{ r: { seatLimit: number } }>('SELECT a2_inspect_member_invite_by_token($1::bytea) AS r', [p.hash])
    return res.rows[0]?.r.seatLimit
  })

async function join(ws: Workspace, people: number) {
  for (let i = 0; i < people; i += 1) expect((await accept(await invited(ws))).ok).toBe(true)
}

const active = async (ws: Workspace) =>
  (await t.admin.query<{ c: number }>("SELECT count(*)::int c FROM membership WHERE tenant_id = $1 AND status = 'ACTIVE'", [ws.tenantId])).rows[0]?.c

describe('b43 member seats', () => {
  it('takes ten members into a default workspace and refuses the eleventh', async () => {
    const ws = await workspace()
    const fifth = await invited(ws)
    expect(await seatLimit(fifth)).toBe(10)
    await join(ws, 9)
    expect(await accept(await invited(ws))).toMatchObject({ ok: false, state: 'seat_full' })
    expect(await active(ws)).toBe(10)
  }, 60_000)

  it("keeps a workspace's own limit", async () => {
    const ws = await workspace(3)
    await join(ws, 2)
    const next = await invited(ws)
    expect(await seatLimit(next)).toBe(3)
    expect(await accept(next)).toMatchObject({ state: 'seat_full' })
  })

  it('gives the last seat to one of two people', async () => {
    const ws = await workspace()
    await join(ws, 8)
    const [a, b] = [await invited(ws), await invited(ws)]
    const results = await Promise.all([accept(a), accept(b)])
    expect(results.map((r) => r.state).sort()).toEqual(['memberok', 'seat_full'])
    expect(await active(ws)).toBe(10)
  }, 60_000)

  it('sends no more invitations than seats are free, also by renewing an expired one', async () => {
    const ws = await workspace(2)
    const session = { tenantId: ws.tenantId, userId: ws.userId } as Parameters<typeof createTeamInvitationInDb>[1]
    n += 1
    const old = (
      await t.admin.query<{ id: string }>(
        "INSERT INTO member_invite (tenant_id, email, role, token_hash, created_at, expires_at, invited_by) VALUES ($1, 'old@seats.example', 'SALES', $2, now() - interval '9 days', now() - interval '2 days', $3) RETURNING id",
        [ws.tenantId, createHash('sha256').update('old').digest(), ws.userId],
      )
    ).rows[0]?.id as string
    expect(await createTeamInvitationInDb(t.db, session, { email: 'one@seats.example', role: 'member' })).toMatchObject({ ok: true })
    expect(await createTeamInvitationInDb(t.db, session, { email: 'two@seats.example', role: 'member' })).toMatchObject({
      ok: false,
      code: 'SEAT_LIMIT_REACHED',
    })
    expect(await resendTeamInvitationInDb(t.db, session, old)).toMatchObject({ ok: false, code: 'SEAT_LIMIT_REACHED' })
  })
})
