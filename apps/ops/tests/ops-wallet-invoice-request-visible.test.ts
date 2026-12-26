// A merchant's invoice request reaches Ops: it is in the ticket queue, its detail names what to invoice, and resolve is stored.
// Real Ops queue and ticket services on PGlite; the ticket rows have the shape POST /api/wallet/invoices writes.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { queryOpsQueuePageFromDb } from '../src/server/ops-queues-pagination'
import { mutateOpsTicketInDb, readOpsTicketFromDb } from '../src/server/ops-ticket'

vi.mock('@/server/db', () => ({ getOpsDb: vi.fn(), hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const uid = (n: number) => `a51b0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const STAFF = uid(1)
const OWNER = uid(2)
const TENANT = uid(3)
const TICKET = uid(4)

describe('Ops sees a merchant invoice request', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF}', 's@inv-ops.test', 'S', now()), ('${OWNER}', 'o@inv-ops.test', 'O', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'SUPPORT');
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
        VALUES ('${TENANT}', 'inv-ops', 'Inv Ops', '甲', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${TENANT}', '${OWNER}', 'OWNER');
      INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by, context)
        VALUES ('${TICKET}', '${TENANT}', 'PAYMENT', 'NORMAL', 'Invoice application · Inv Ops', 'ADMIN', '${OWNER}',
                '{"requestKind":"WALLET_INVOICE_APPLICATION"}'::jsonb);
      INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
        VALUES ('${TENANT}', '${TICKET}', 'USER', '${OWNER}', 'Invoice Title: Inv Ops');
      COMMIT;
    `)
  }, 180_000)

  afterAll(async () => {
    await tdb.close()
  })

  it('lists it, opens it and resolves it', async () => {
    const db = createEntryDb(tdb.appDriver, 'ops')
    const queue = await queryOpsQueuePageFromDb(db, { staffId: STAFF, queue: 'billing-dispute' })
    expect(queue.items.map((r) => r.subjectLabel)).toContain('PAYMENT · Invoice application · Inv Ops')

    const view = await readOpsTicketFromDb(db, { staffId: STAFF, ticketId: TICKET })
    expect(view.status).toBe('OPEN')
    expect(view.messages[0]?.body).toContain('Invoice Title: Inv Ops')

    await mutateOpsTicketInDb(db, { staffId: STAFF, ticketId: TICKET, action: 'resolve' })
    expect((await readOpsTicketFromDb(db, { staffId: STAFF, ticketId: TICKET })).status).toBe('RESOLVED')
  })
})
