// Dot3 S2 · D4-02 / A2-02 / A2-05. Match the existing follow-up and forecast PUT preconditions.
// Synthetic data only. The reader uses a restricted app connection, never the seed connection.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d4020000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  paused = id(3)
const owner = id(10),
  rep = id(11),
  viewer = id(12),
  admin = id(13),
  finance = id(14),
  editor = id(15),
  bulk = id(16)
const max = { amountMinor: '9223372036854775807', currency: 'EUR' }
const first = { id: id(101), expectedNextFollowUpOn: '2032-02-29', expected: max }
const second = { id: id(104), expectedNextFollowUpOn: null, expected: { amountMinor: '0', currency: 'JPY' } }
const third = { id: id(107), expectedNextFollowUpOn: '2031-01-02', expected: null }
const blank = (n: number) => ({ id: id(n), expectedNextFollowUpOn: null, expected: null })
const mine = [first, second, third, blank(109)]
const empty = { items: [], nextCursor: null }
let fixture: TestDb
let db: Db

async function read(tenantId: string, userId: string, options?: { after?: string | null; limit?: number }) {
  const { listOwnDealEditBaselinesInDb } = await import('@platform/db-repositories/own-deal-edit-baselines')
  return listOwnDealEditBaselinesInDb(db, tenantId, userId, options)
}

beforeAll(async () => {
  // Explicit files: the package script otherwise limits the test DB to 0001–0006.
  fixture = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','deals-a','Vendor A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','deals-b','Vendor B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','deals-c','Vendor C','丙','CN','lighting','1.0','SUSPENDED',false);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, rep, viewer, admin, finance, editor, bulk].map((user, i) => `('${user}','deal-${i}@example.test','Member ${i}')`).join(',')};
    INSERT INTO membership(id,tenant_id,user_id,role) VALUES
      ('${id(20)}','${a}','${owner}','OWNER'), ('${id(21)}','${a}','${rep}','SALES'),
      ('${id(22)}','${a}','${viewer}','VIEWER'), ('${id(23)}','${a}','${admin}','ADMIN'),
      ('${id(24)}','${a}','${finance}','FINANCE'), ('${id(25)}','${a}','${editor}','EDITOR'),
      ('${id(26)}','${a}','${bulk}','SALES'), ('${id(27)}','${b}','${owner}','OWNER'),
      ('${id(28)}','${b}','${rep}','ADMIN'), ('${id(29)}','${paused}','${owner}','OWNER');
    INSERT INTO contact(id,tenant_id,name,email) VALUES ('${id(30)}','${a}','Buyer','sample@example.test');
    INSERT INTO inquiry(id,tenant_id,channel,message) VALUES ('${id(31)}','${a}','EMAIL','Private inquiry');
    INSERT INTO deal(id,tenant_id,owner_membership_id,title,stage,next_follow_up_on,amount_minor,currency) VALUES
      ('${id(109)}','${a}','${id(21)}','Private D','NEW',NULL,NULL,NULL),
      ('${id(108)}','${a}','${id(21)}','Closed','LOST',NULL,1,'USD'),
      ('${id(107)}','${a}','${id(21)}','Private C','QUOTED','2031-01-02',NULL,NULL),
      ('${id(106)}','${a}',NULL,'Unassigned','IN_PROGRESS',NULL,NULL,NULL),
      ('${id(105)}','${a}','${id(21)}','Closed','WON',NULL,2,'EUR'),
      ('${id(104)}','${a}','${id(21)}','Private B','IN_PROGRESS',NULL,0,'JPY'),
      ('${id(103)}','${a}','${id(20)}','Owner only','NEW',NULL,NULL,NULL),
      ('${id(102)}','${b}','${id(28)}','Other tenant','NEW',NULL,NULL,NULL),
      ('${id(101)}','${a}','${id(21)}','Private A','NEGOTIATING','2032-02-29',9223372036854775807,'EUR'),
      ('${id(110)}','${a}','${id(22)}','Former salesperson','QUOTED',NULL,NULL,NULL),
      ('${id(111)}','${paused}','${id(29)}','Paused','NEW',NULL,NULL,NULL);
    UPDATE deal SET contact_id='${id(30)}',inquiry_id='${id(31)}',created_by='${owner}' WHERE id='${id(101)}';
    INSERT INTO deal(id,tenant_id,owner_membership_id,title)
      SELECT ('d4020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${a}','${id(26)}','Catalog'
      FROM generate_series(251,201,-1) n;
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D4: current member’s open-deal edit baselines', () => {
  it('control: both PUT preconditions exist in the migrated DB, while inquiry read alone does not authorize edits', async () => {
    for (const [userId, reply] of [
      [rep, true],
      [viewer, false],
    ] as const) {
      const result = await db.asTenant({ tenantId: a, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query(
          `SELECT app_member_can(tenant_id,'inquiry.view','read') AS visible,
         app_member_can(tenant_id,'inquiry.reply','write') AS reply,
         amount_minor::text AS amount, currency, to_char(next_follow_up_on,'YYYY-MM-DD') AS day
         FROM deal WHERE id=$1`,
          [first.id],
        ),
      )
      expect(result.rows).toStrictEqual([{ visible: true, reply, amount: max.amountMinor, currency: 'EUR', day: '2032-02-29' }])
    }
  })

  it('projects only the exact editable baselines in one read-only MEMBER transaction, with no title, contacts or source data', async () => {
    const access = vi.spyOn(db, 'asTenant')
    try {
      expect(await read(a, rep)).toStrictEqual({ items: mine, nextCursor: null })
      expect(access).toHaveBeenCalledTimes(1)
      expect(access).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }), expect.any(Function))
    } finally {
      access.mockRestore()
    }
  })

  it('uses this tenant’s current membership even for OWNER, ADMIN and the same account in another onboarding tenant', async () => {
    expect(await read(a, owner)).toStrictEqual({ items: [blank(103)], nextCursor: null })
    expect(await read(b, rep)).toStrictEqual({ items: [blank(102)], nextCursor: null })
    expect(await read(b, owner)).toStrictEqual(empty)
    expect(await read(a, admin)).toStrictEqual(empty)
  })

  it('denies insufficient write permission, missing membership and a suspended tenant, not a successful empty result', async () => {
    for (const [tenant, user] of [
      [a, viewer],
      [a, finance],
      [a, editor],
      [b, admin],
      [paused, owner],
    ] as const) {
      await expect(read(tenant, user)).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('rechecks suspension and reactivation of an assigned member without changing the other tenant', async () => {
    const suspend = (value: boolean) =>
      fixture.admin.exec(`SET ROLE app_platform;
      UPDATE membership SET status='${value ? 'SUSPENDED' : 'ACTIVE'}',suspended_at=${value ? 'now()' : 'NULL'} WHERE id='${id(21)}'; RESET ROLE;`)
    await suspend(true)
    try {
      await expect(read(a, rep)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await read(b, rep)).toStrictEqual({ items: [blank(102)], nextCursor: null })
    } finally {
      await suspend(false)
    }
    expect(await read(a, rep)).toStrictEqual({ items: mine, nextCursor: null })
  })

  it('applies eligibility before the UUID cursor and limit; exactly full final pages do not promise another page', async () => {
    const page = await read(a, rep, { after: null, limit: 2 })
    expect(page).toStrictEqual({ items: [first, second], nextCursor: second.id })
    expect(await read(a, rep, { after: page.nextCursor, limit: 2 })).toStrictEqual({ items: [third, blank(109)], nextCursor: null })
    expect(await read(a, rep, { after: id(109), limit: 1 })).toStrictEqual(empty)
    expect(await read(a, rep, { limit: 1 })).toStrictEqual({ items: [first], nextCursor: first.id })
  })

  it('defaults to 50 and resumes at row 51 once, without returning the lookahead item twice', async () => {
    const items = Array.from({ length: 50 }, (_, i) => blank(201 + i))
    const page = await read(a, bulk)
    expect(page).toStrictEqual({ items, nextCursor: id(250) })
    expect(await read(a, bulk, { limit: 50 })).toStrictEqual(page)
    expect(await read(a, bulk, { after: page.nextCursor })).toStrictEqual({ items: [blank(251)], nextCursor: null })
  })

  it('reflects a new calendar day and a corrected forecast on a fresh read, then retires the closed deal', async () => {
    const update = (fields: string) => fixture.admin.exec(`SET ROLE app_platform; UPDATE deal SET ${fields} WHERE id='${id(102)}'; RESET ROLE;`)
    expect(await read(b, rep)).toStrictEqual({ items: [blank(102)], nextCursor: null })
    try {
      await update("next_follow_up_on='2032-03-01',amount_minor=1279,currency='USD'")
      expect(await read(b, rep)).toStrictEqual({
        items: [{ id: id(102), expectedNextFollowUpOn: '2032-03-01', expected: { amountMinor: '1279', currency: 'USD' } }],
        nextCursor: null,
      })
      await update("stage='WON'")
      expect(await read(b, rep)).toStrictEqual(empty)
    } finally {
      await update("stage='NEW',next_follow_up_on=NULL,amount_minor=NULL,currency=NULL")
    }
  })

  it('reports invalid input for invalid IDs, an invalid cursor, or a page size outside the integer range 1–50', async () => {
    await expect(read('', rep)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(a, '')).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(a, rep, { after: 'not-a-cursor' })).rejects.toMatchObject({ code: 'invalid_input' })
    for (const limit of [0, 51, 1.5]) {
      await expect(read(a, rep, { limit })).rejects.toMatchObject({ code: 'invalid_input' })
    }
  })
})
