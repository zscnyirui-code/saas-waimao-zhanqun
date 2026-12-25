import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockGetDb = vi.fn()
const mockCurrentSession = vi.fn()
vi.mock('@/server/db', () => ({ getDb: () => mockGetDb() }))
vi.mock('@/server/session', () => ({ currentSession: () => mockCurrentSession(), requireSession: () => mockCurrentSession() }))

import { POST as postOffboard } from '@/app/api/members/[memberId]/offboard/route'
import { loadMemberOffboardSnapshotFromDb } from '@/server/team-members-pg'

const ORIGIN = 'https://admin.zhanqun.test'

describe('archived offboarding record after a reload (real PGlite)', () => {
  let tdb: TestDb
  const ids = { tenant: '', owner: '', ownerMember: '', salesMember: '' }

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    await tdb.db.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed offboard archive test' }, async (tx) => {
      const id = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id ?? ''
      const pack = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      ids.tenant = await id(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('arch-a', 'Arch Co', '甲', 'MY', $1, $2, 'ACTIVE') RETURNING id::text AS id",
        [pack?.pack_code, pack?.version],
      )
      const user = (email: string, name: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])
      const member = (uid: string, role: string) =>
        id("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE') RETURNING id::text AS id", [
          ids.tenant,
          uid,
          role,
        ])
      ids.owner = await user('owner@arch.test', 'Alice Owner')
      ids.ownerMember = await member(ids.owner, 'OWNER')
      const sales = await user('sales@arch.test', 'Carol Sales')
      ids.salesMember = await member(sales, 'SALES')
      await tx.query("INSERT INTO inquiry (tenant_id, channel, subject, message, assignee_id) VALUES ($1::uuid, 'MANUAL', 'Pumps', 'Need pumps', $2::uuid)", [
        ids.tenant,
        sales,
      ])
    })
    mockGetDb.mockReturnValue(tdb.db)
    mockCurrentSession.mockResolvedValue({ tenantId: ids.tenant, userId: ids.owner })
  })

  afterAll(async () => {
    await tdb.close()
  })

  const offboard = (verificationCode: string) =>
    postOffboard(
      new Request(`${ORIGIN}/api/members/${ids.salesMember}/offboard`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ assigneeMemberId: ids.ownerMember, expectedVersion: 1, verificationCode, preserveFirstResponseDeadline: true }),
      }),
      { params: Promise.resolve({ memberId: ids.salesMember }) },
    )

  it('keeps who took over and how many items moved', async () => {
    const res = await offboard('')
    expect(res.status).toBe(200)

    const snapshot = await loadMemberOffboardSnapshotFromDb(tdb.db, { tenantId: ids.tenant, userId: ids.owner } as never)
    expect(snapshot?.members?.find((m) => m.id === ids.salesMember)).toMatchObject({
      archivedTransferredCount: 1,
      handoffAssigneeName: 'Alice Owner',
      handoffAssigneeEmail: 'owner@arch.test',
    })
  })
})
