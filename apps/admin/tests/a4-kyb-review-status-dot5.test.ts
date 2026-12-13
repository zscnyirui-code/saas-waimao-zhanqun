// A4-10/12: only synthetic case status metadata. No real identities, documents,
// screening, payment or verification service. The platform initiates a re-review
// in the local DB; the merchant only uses the actual status GET handler.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/kyb/status/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Owner = { tenantId: string; userId: string }
const laterReview = '2027-10-01T08:00:00.000Z'

async function seed(fixture: TestDb) {
  const a = { tenantId: randomUUID(), userId: randomUUID() }
  const b = { tenantId: randomUUID(), userId: randomUUID() }
  const staffId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'reviewer@example.test','Fixture reviewer')", [staffId])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'REVIEWER')", [staffId])
    for (const [owner, slug, round, nextReview] of [
      [a, 'review-alpha', 1, null],
      [b, 'review-beta', 4, laterReview],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,$2,'Fixture','示例','MY','lighting','1.0','ACTIVE')`,
        [owner.tenantId, slug],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture owner')", [owner.userId, slug + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [owner.tenantId, owner.userId])
      // Each previous round already consumed its appeal. Only placeholders for the required columns.
      await tx.query(
        `INSERT INTO kyb_case(tenant_id,status,review_round,appeal_used,registration_country,registration_no,
           legal_name,legal_representative,registered_address,submitted_at,decided_at,approved_at,next_review_at)
         VALUES ($1,'APPROVED',$2,true,'MY','-','-','-','-',now(),now(),now(),$3)`,
        [owner.tenantId, round, nextReview],
      )
    }
  })
  return { a, b, staffId }
}

async function status(owner: Owner) {
  currentSession.mockResolvedValue(owner)
  const response = await GET(new Request('https://merchant.example.test/api/merchant/kyb/status'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

it('reports the next review round and a fresh appeal on the same case, without advancing the other merchant', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const { a, b, staffId } = await seed(fixture)
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const ops = createEntryDb(fixture.appDriver, 'ops')
    const before = { case: { status: 'APPROVED', reviewRound: 1, appealUsed: true, nextReviewAt: null } }
    const unchanged = { case: { status: 'APPROVED', reviewRound: 4, appealUsed: true, nextReviewAt: laterReview } }
    expect(await status(a)).toStrictEqual(before)
    expect(await status(b)).toStrictEqual(unchanged)

    // Only change status. Migration 0130, not the fixture, must advance the round and reset the appeal.
    const updated = await ops.asPlatform({ staffId, tenantId: a.tenantId, reason: 'Synthetic company change review' }, (tx) =>
      tx.query("UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1 AND status = 'APPROVED'", [a.tenantId]),
    )
    expect(updated.rowCount).toBe(1)
    const reopened = { case: { status: 'IN_REVIEW', reviewRound: 2, appealUsed: false, nextReviewAt: null } }
    expect(await status(a)).toStrictEqual(reopened)
    expect(await status(b)).toStrictEqual(unchanged)
    expect(await status(a)).toStrictEqual(reopened)
    expect(await status(b)).toStrictEqual(unchanged)
  } finally {
    await fixture.close()
  }
}, 120_000)
