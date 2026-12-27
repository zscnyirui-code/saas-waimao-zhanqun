// One ticket, one reference: the Ops list and search use the merchant's TKT-XXXXXX and still find the earlier forms.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { listOpsTicketsFromDb, parseOpsTicketListQuery } from '../src/server/ops-ticket-list'
import { queryOpsOverviewMetricsFromDb } from '../src/server/ops-workbench-loader'

const uid = (n: number) => `0f280000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [STAFF, TENANT_A, TENANT_B, OWNER] = [uid(1), uid(2), uid(3), uid(4)]
const TICKET = '8e055506-0000-4000-8000-05bab64dc0de'
const OTHER = '11111111-0000-4000-8000-000000aaaaaa'

let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'ops@example.test', 'ops'), ($2, 'a@shop.test', 'a')`, [STAFF, OWNER])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')`, [STAFF])

    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b28-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE'), ($2, 'b28-b', 'B Co', 'B Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $3, 'OWNER', 'ACTIVE'), ($2, $3, 'OWNER', 'ACTIVE')`, [
      TENANT_A,
      TENANT_B,
      OWNER,
    ])
    await tx.query(
      `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by)
       VALUES ($1, $3, 'GENERAL', 'NORMAL', 'Domain question', 'ADMIN', $5), ($2, $4, 'GENERAL', 'NORMAL', 'Other', 'ADMIN', $5)`,
      [TICKET, OTHER, TENANT_A, TENANT_B, OWNER],
    )
  })
}, 180_000)

afterAll(async () => {
  await tdb?.close()
})

describe('ticket reference in Ops', () => {
  it('finds a ticket by the merchant reference and by every earlier form', async () => {
    const db = createEntryDb(tdb.appDriver, 'ops')
    const found = async (q: string) => (await listOpsTicketsFromDb(db, { ...parseOpsTicketListQuery({ q }), staffId: STAFF })).items.map((t) => t.id)
    for (const q of ['TKT-4DC0DE', 'tkt-4dc0de', 'TKT-01-4DC0DE', 'Ref TKT-4DC0DE', 'TKT-8e055506', '8e055506', TICKET, TICKET.toUpperCase()])
      expect(await found(q), q).toEqual([TICKET])
    expect(await found('TKT-000000')).toEqual([])
    expect(await found('Domain')).toEqual([TICKET])
  })

  it('labels the queue rows with the same reference', async () => {
    const overview = await queryOpsOverviewMetricsFromDb(createEntryDb(tdb.appDriver, 'ops'), STAFF)
    const labels = JSON.stringify(overview)
    expect(labels).toContain('TKT-4DC0DE')
    expect(labels).not.toContain('TKT-8e055506')
  })
})
