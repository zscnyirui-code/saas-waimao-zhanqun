// Dot3 S2 · D2-01, A2-06, D1-07. Entire schema, synthetic records, a real restricted DB entry.
// A missing repository entry is deliberately visible as a per-case failure, not a skipped suite.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const uuid = (index: number) => `d2120000-0000-4000-8000-${String(index).padStart(12, '0')}`
const a = uuid(1)
const b = uuid(2)
const empty = uuid(3)
const owner = uuid(10)
const rep = uuid(11)
const colleague = uuid(12)
const viewer = uuid(13)
const editor = uuid(14)
const otherOwner = uuid(15)
const finance = uuid(16)
const paused = uuid(17)
const waiting = uuid(18)
const timestamp = '2026-11-18T10:45:23.123Z'
const earlier = '2026-11-18T10:40:22.000Z'
const mine = { id: uuid(21), status: 'IN_PROGRESS', channel: 'WEB_FORM', receivedAtIso: timestamp }
const theirs = { id: uuid(22), status: 'NEW', channel: 'EMAIL', receivedAtIso: timestamp }
const unassigned = { id: uuid(23), status: 'QUOTED', channel: 'MANUAL', receivedAtIso: timestamp }
const oldest = { id: uuid(24), status: 'WON', channel: 'TRADE_SHOW', receivedAtIso: earlier }
const outside = { id: uuid(25), status: 'NEW', channel: 'WEB_FORM', receivedAtIso: timestamp }
// Newer created_at wins a received_at tie. For equal timestamps use id ASC, not insertion order.
const all = [unassigned, mine, theirs, oldest]
let fixture: TestDb
let members: Db

async function read(tenantId: string, userId: string) {
  const { listMemberInquiryInboxInDb } = await import('@platform/db-repositories/inquiry-member-inbox')
  return listMemberInquiryInboxInDb(members, tenantId, userId)
}

beforeAll(async () => {
  // This workspace's default test script narrows migrations to 0001–0006. Do not use that range.
  fixture = await createTestDb({ files: loadMigrations() })
  members = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only) VALUES
      ('${a}','desk-a','Synthetic A','甲','CN','lighting','1.0',true),
      ('${b}','desk-b','Synthetic B','乙','CN','lighting','1.0',true),
      ('${empty}','desk-empty','Synthetic empty','丙','CN','lighting','1.0',false);
    INSERT INTO user_account (id,email,display_name) VALUES
      ${[owner, rep, colleague, viewer, editor, otherOwner, finance, paused, waiting].map((user, index) => `('${user}','desk-${index}@example.test','Member ${index}')`).join(',')};
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${a}','${owner}','OWNER'), ('${a}','${rep}','SALES'), ('${a}','${colleague}','SALES'),
      ('${a}','${viewer}','VIEWER'), ('${a}','${editor}','EDITOR'), ('${a}','${finance}','FINANCE'),
      ('${a}','${paused}','VIEWER'), ('${a}','${waiting}','SALES'),
      ('${b}','${otherOwner}','OWNER'), ('${b}','${rep}','VIEWER'), ('${empty}','${owner}','OWNER');
    INSERT INTO inquiry (id, tenant_id, channel, status, assignee_id, received_at, created_at, message, is_test) VALUES
      ('${theirs.id}','${a}','EMAIL','NEW','${colleague}','${timestamp}','2026-11-18T10:46Z','Synthetic B request',false),
      ('${mine.id}','${a}','WEB_FORM','IN_PROGRESS','${rep}','2026-11-18T18:45:23.123+08:00','2026-11-18T10:46Z','Synthetic A request',false),
      ('${unassigned.id}','${a}','MANUAL','QUOTED',NULL,'${timestamp}','2026-11-18T10:47Z','Unassigned',false),
      ('${oldest.id}','${a}','TRADE_SHOW','WON','${rep}','${earlier}','2026-11-18T10:48Z','Older lead',false),
      ('${outside.id}','${b}','WEB_FORM','NEW','${otherOwner}','${timestamp}','2026-11-18T10:46Z','Other tenant',false),
      ('${uuid(26)}','${a}','WEB_FORM','NEW','${rep}','${timestamp}','2026-11-18T10:46Z','Daily probe',true),
      ('${uuid(27)}','${a}','EMAIL','SPAM','${rep}','${timestamp}','2026-11-18T10:46Z','Quarantine',false);
    UPDATE inquiry SET buyer_name='Synthetic buyer',buyer_email='buyer@example.test',buyer_phone='+12025550123',
        buyer_company='Sample company',subject='Private subject',summary_zh='合成摘要',
        tags=ARRAY['sample'],translations='{"en":{"message":"Synthetic message"}}'
      WHERE tenant_id='${a}';
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D2: persisted member inbox, restricted to summary data', () => {
  it('fixture control: the full database sees distinct read permissions and all six A records before member filtering', async () => {
    for (const [userId, canRead] of [
      [viewer, true],
      [editor, false],
    ] as const) {
      const result = await members.asTenant({ tenantId: a, userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
        tx.query(
          `SELECT app_member_can($1::uuid,'inquiry.view','read') AS allowed,
          count(*)::int AS total, count(*) FILTER (WHERE is_test)::int AS probes,
          count(*) FILTER (WHERE status='SPAM')::int AS spam FROM inquiry`,
          [a],
        ),
      )
      expect(result.rows).toStrictEqual([{ allowed: canRead, total: 6, probes: 1, spam: 1 }])
    }
  })
  it('returns precisely the four summary fields in deterministic order, never the assignee, contact, subject, text or tags', async () => {
    for (const user of [owner, viewer, finance]) expect(await read(a, user)).toStrictEqual(all)
  })
  it('opens a single read-only member transaction tied to this user and tenant', async () => {
    const access = vi.spyOn(members, 'asTenant')
    try {
      expect(await read(a, rep)).toStrictEqual([mine, oldest])
      expect(access).toHaveBeenCalledTimes(1)
      expect(access).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }), expect.any(Function))
    } finally {
      access.mockRestore()
    }
  })
  it('reads the same member’s scope from each tenant independently, hiding the probes, spam, unassigned and other sales rows', async () => {
    expect(await read(a, rep)).toStrictEqual([mine, oldest])
    expect(await read(a, colleague)).toStrictEqual([theirs])
    expect(await read(b, rep)).toStrictEqual([outside])
    expect(await read(b, otherOwner)).toStrictEqual([outside])
  })
  it('applies the current sales-only flag on every read, including when re-enabled', async () => {
    const change = (value: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
       UPDATE tenant SET sales_sees_own_inquiries_only=${value} WHERE id='${a}'; RESET ROLE;`)
    await change(false)
    try {
      expect(await read(a, rep)).toStrictEqual(all)
      expect(await read(a, waiting)).toStrictEqual(all)
    } finally {
      await change(true)
    }
    expect(await read(a, rep)).toStrictEqual([mine, oldest])
    expect(await read(a, waiting)).toStrictEqual([])
  })
  it('distinguishes an authorized empty list from a denied role or missing membership', async () => {
    expect(await read(empty, owner)).toStrictEqual([])
    expect(await read(a, waiting)).toStrictEqual([])
    await expect(read(a, editor)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(read(empty, otherOwner)).rejects.toMatchObject({ code: 'forbidden' })
  })
  it('a suspended member loses access, and reactivation restores the ordinary read-only scope', async () => {
    expect(await read(a, paused)).toStrictEqual(all)
    await fixture.admin.exec(`SET ROLE app_platform; UPDATE membership SET status='SUSPENDED',suspended_at=now()
       WHERE tenant_id='${a}' AND user_id='${paused}'; RESET ROLE;`)
    try {
      await expect(read(a, paused)).rejects.toMatchObject({ code: 'forbidden' })
    } finally {
      await fixture.admin.exec(`SET ROLE app_platform; UPDATE membership SET status='ACTIVE',suspended_at=NULL
       WHERE tenant_id='${a}' AND user_id='${paused}'; RESET ROLE;`)
    }
    expect(await read(a, paused)).toStrictEqual(all)
  })
  it('reports invalid input for a missing tenant or user identifier', async () => {
    await expect(read('', owner)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(a, '')).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
