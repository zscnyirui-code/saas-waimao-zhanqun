import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/support/tickets/[ticketId]/status/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a7020000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [a, b, viewer, owner, inactive] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string]
const read = (ticketId: string, query = '') =>
  GET(new Request(`https://merchant.example.test/api/support/tickets/${ticketId}/status${query}`), { params: Promise.resolve({ ticketId }) })
const verify = (r: Response, status: number) => {
  expect(r.status).toBe(status)
  expect(r.headers.get('Cache-Control')).toBe('private, no-store')
}
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${a}','a7-own-status-a','Fixture A','示例甲','SG','lighting','1.0'),('${b}','a7-own-status-b','Fixture B','示例乙','SG','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${viewer}','a7-v@example.test','Viewer'),('${owner}','a7-o@example.test','Owner'),('${inactive}','a7-i@example.test','Inactive');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ('${a}','${viewer}','VIEWER','ACTIVE',NULL),('${b}','${viewer}','VIEWER','ACTIVE',NULL),
       ('${a}','${owner}','OWNER','ACTIVE',NULL),('${b}','${owner}','OWNER','ACTIVE',NULL),('${a}','${inactive}','EDITOR','SUSPENDED',now());
    INSERT INTO ticket(id,tenant_id,opened_by,subject,source,status,first_response_due_at,first_responded_at,external_ref,context,assignee_id) VALUES
      ('${id(10)}','${a}','${viewer}','Private claim A','ADMIN','WAITING_CUSTOMER','2026-03-03 15:12:02+03','2026-03-03 10:10:01+00','chat-synthetic-1','{"privateContact":"private@example.test"}','${owner}'),
      ('${id(11)}','${a}','${viewer}','No SLA yet','ADMIN','OPEN',NULL,NULL,NULL,'{}',NULL),
      ('${id(12)}','${a}','${owner}','Colleague only','ADMIN','OPEN',NULL,NULL,NULL,'{}',NULL),
      ('${id(13)}','${b}','${viewer}','Other tenant','ADMIN','OPEN',NULL,NULL,NULL,'{}',NULL),
      ('${id(14)}','${a}',NULL,'Platform opened','STAFF','OPEN',NULL,NULL,NULL,'{}',NULL);
    RESET ROLE;`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: viewer })
  getDb.mockReset().mockResolvedValue(fixture.db)
})
describe('A7-02 status of a ticket opened by the current member', () => {
  it('returns only the three stored status and SLA fields in UTC, without assignments or context', async () => {
    const r = await read(id(10))
    verify(r, 200)
    expect(await r.json()).toEqual({ status: 'WAITING_CUSTOMER', firstResponseDueAt: '2026-03-03T12:12:02.000Z', firstRespondedAt: '2026-03-03T10:10:01.000Z' })
  })
  it('preserves both null clocks; a read does not mark a response or change the ticket', async () => {
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query('SELECT status,first_responded_at,first_response_due_at,updated_at FROM ticket WHERE id=$1', [id(11)])).rows
      })
    const original = await snapshot()
    for (let n = 0; n < 2; n++) {
      const r = await read(id(11))
      verify(r, 200)
      expect(await r.json()).toEqual({ status: 'OPEN', firstResponseDueAt: null, firstRespondedAt: null })
    }
    expect(await snapshot()).toEqual(original)
  })
  it('makes another member, another tenant, staff-opened and missing tickets indistinguishable', async () => {
    const baseline = await read(id(99))
    verify(baseline, 404)
    const missing = await baseline.json()
    for (const n of [12, 13, 14]) {
      const r = await read(id(n))
      verify(r, 404)
      expect(await r.json()).toEqual(missing)
    }
    currentSession.mockResolvedValue({ tenantId: a, userId: owner })
    const ownerCannotSeeViewerTicket = await read(id(10))
    verify(ownerCannotSeeViewerTicket, 404)
    expect(await ownerCannotSeeViewerTicket.json()).toEqual(missing)
    currentSession.mockResolvedValue({ tenantId: b, userId: viewer })
    verify(await read(id(13)), 200)
  })
  it('distinguishes no session from a suspended or absent membership', async () => {
    currentSession.mockResolvedValue(null)
    verify(await read(id(11)), 401)
    currentSession.mockResolvedValue({ tenantId: a, userId: inactive })
    verify(await read(id(11)), 403)
    currentSession.mockResolvedValue({ tenantId: b, userId: inactive })
    verify(await read(id(13)), 403)
  })
  it('rejects malformed ticket IDs and query parameters without reading the database', async () => {
    verify(await read('not-a-uuid'), 400)
    verify(await read(id(10), '?tenantId=' + b + '&openedBy=' + owner), 400)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('returns safe private unavailability when storage fails', async () => {
    getDb.mockRejectedValue(new Error('synthetic private connection detail'))
    const r = await read(id(11))
    verify(r, 503)
    expect(await r.json()).toEqual({ code: 'external_unavailable' })
  })
})
