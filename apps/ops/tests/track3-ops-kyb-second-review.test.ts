// OPS:/kyb/[caseId]：没有风险评级的案件，判定要第二人复核；另一位员工能看到并确认，确认后才对商户生效。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { finalizeOpsHighRiskKybDecisionFromApi, readPendingOpsKybReview, submitOpsKybDecisionFromApi } from '@/server/ops-kyb-processing-api'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('server-only', () => ({}))

const id = (n: number) => `0e6b0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, FIRST, SECOND, READER, CASE] = [id(1), id(21), id(22), id(23), id(31)] as [string, string, string, string, string]

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'kyb-second', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    for (const [user, role] of [
      [FIRST, 'PLATFORM_ADMIN'],
      [SECOND, 'OPERATIONS'],
      [READER, 'REVIEWER'],
    ]) {
      await tx.query('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $2)', [user, `${role}@kyb.test`])
      await tx.query('INSERT INTO staff_account(user_id, role) VALUES ($1, $2)', [user, role])
    }
    await tx.query(
      `INSERT INTO kyb_case(id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at)
       VALUES ($1, $2, 'Acme Sdn Bhd', 'MY', '201801012345', 'Tan Ah Kow', '8 Jalan Ampang', 'IN_REVIEW', now() - interval '1 hour')`,
      [CASE, TENANT],
    )
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

describe('OPS KYB second-person review', () => {
  it('lets a different staff member see and apply the pending decision', async () => {
    expect(await readPendingOpsKybReview(db, { staffId: SECOND, caseId: CASE })).toBeNull()
    const proposed = await submitOpsKybDecisionFromApi(db, {
      staffId: FIRST,
      caseId: CASE,
      body: {
        expectedVersion: 1,
        decision: 'REJECTED',
        reason: 'Registry record does not match',
        idempotencyKey: 'kyb-second-review-0001',
        staffRiskLevel: 'HIGH',
        reviewMode: 'SECOND_PERSON',
      },
    })
    expect(proposed).toMatchObject({ ok: true, status: 'PENDING_REVIEW' })

    expect((await readPendingOpsKybReview(db, { staffId: FIRST, caseId: CASE }))?.canConfirm).toBe(false)
    expect((await readPendingOpsKybReview(db, { staffId: READER, caseId: CASE }))?.canConfirm).toBe(false)
    const pending = await readPendingOpsKybReview(db, { staffId: SECOND, caseId: CASE })
    expect(pending).toMatchObject({ decision: 'REJECTED', requestedByName: 'PLATFORM_ADMIN@kyb.test', expectedVersion: 1, canConfirm: true })

    const applied = await finalizeOpsHighRiskKybDecisionFromApi(db, {
      reviewerStaffId: SECOND,
      staffActionId: pending?.staffActionId ?? '',
      body: { expectedVersion: 1, reviewNote: 'Checked the registry too' },
    })
    expect(applied).toMatchObject({ ok: true, kybCase: { status: 'REJECTED' } })
    expect(await readPendingOpsKybReview(db, { staffId: SECOND, caseId: CASE })).toBeNull()
  })
})
