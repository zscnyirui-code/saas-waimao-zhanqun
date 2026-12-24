import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { completeEmailLogin, configureAdminAuthBackend, startEmailLogin } from '@/server/auth'
import { inviteTokenFromPath } from '@/server/invite-join'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let TENANT = ''
const TOKEN = 'invite-token-for-new-person-0001'
const EMAIL = 'newhire@invitee.example'
let testDb: TestDb
const codes = new Map<string, string>()

async function signIn(email: string, path: string | null) {
  const { challengeId } = await startEmailLogin(email)
  return completeEmailLogin(challengeId, codes.get(challengeId) ?? '', { inviteToken: inviteTokenFromPath(path) })
}

const memberships = () =>
  testDb.db.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'test readback' }, async (tx) => {
    const res = await tx.query<{ tenant_id: string; role: string }>(
      'SELECT m.tenant_id, m.role FROM membership m JOIN user_account u ON u.id = m.user_id WHERE lower(u.email) = $1',
      [EMAIL],
    )
    return res.rows
  })

beforeAll(async () => {
  testDb = await createTestDb()
  const owner = await testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@invitee.example', 'Inviter Co', 'inviter', 'lighting', 'en', NULL)",
    )
    return res.rows[0] as { out_tenant_id: string; out_user_id: string }
  })
  TENANT = owner.out_tenant_id
  await testDb.db.asTenant({ tenantId: TENANT, userId: owner.out_user_id, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      "INSERT INTO member_invite (tenant_id, email, role, token_hash, expires_at, invited_by) VALUES ($1, $2, 'SALES', $3, now() + interval '7 days', $4)",
      [TENANT, EMAIL, createHash('sha256').update(TOKEN).digest(), owner.out_user_id],
    )
  })
  configureAdminAuthBackend({ db: testDb.db, otpDeliverer: ({ challengeId, code }) => void codes.set(challengeId, code) })
}, 120_000)

afterAll(async () => {
  configureAdminAuthBackend(null)
  await testDb.close()
})

describe('A2-03 an invited person who has no account yet', () => {
  it('is not let in without the invitation', async () => {
    expect(await signIn(EMAIL, '/invite/wrong-token-000000000000')).toBeNull()
    expect(await memberships()).toEqual([])
  })

  it('signs in through the invitation into the inviting workspace only', async () => {
    const session = await signIn(EMAIL, `/invite/${TOKEN}`)
    expect(session?.tenantId).toBe(TENANT)
    expect(await memberships()).toEqual([{ tenant_id: TENANT, role: 'SALES' }])
  })
})
