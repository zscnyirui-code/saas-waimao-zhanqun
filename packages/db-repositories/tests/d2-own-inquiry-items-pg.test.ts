// D2-02 / D1-02, A2-02/06: open a known assignment, never reconstruct a basket from product_ids.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d2021100-0000-4000-8000-${String(n).padStart(12, '0')}`
const shop = id(1),
  onboarding = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  viewer = id(12),
  inactive = id(13),
  editor = id(14)
const renamed = id(20),
  removed = id(21),
  inferred = id(22)
const basket = id(100),
  empty = id(101),
  many = id(102),
  transfer = id(103),
  otherShop = id(104)
const unassigned = id(105),
  spam = id(106),
  trial = id(107),
  readOnly = id(108),
  suspended = id(109),
  unavailable = id(110)
const phases = ['NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST']
const literal = '  灯板 📦 · Co\u0302té  '
const line = (n: number) => ({ id: id(n), productId: null, productName: `Item ${n}`, quantity: null, unit: null })
const range = (n: number, count: number) => Array.from({ length: count }, (_, i) => n + i)
// Each group is inserted in reverse. Position takes priority over ID; a tie spans rows 20/21.
const order = [...range(900, 19), ...range(700, 20), 600]
let fixture: TestDb
let db: Db

async function versions() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT (id,xmin::text)::text FROM inquiry ORDER BY id) AS headers,
      ARRAY(SELECT (id,xmin::text)::text FROM inquiry_item ORDER BY id) AS lines,
      (SELECT count(*) FROM inquiry_event) AS history, (SELECT count(*) FROM audit_log) AS audits,
      (SELECT count(*) FROM reply_draft) AS drafts, (SELECT count(*) FROM outbound_message) AS messages,
      (SELECT count(*) FROM event_outbox) AS events, (SELECT count(*) FROM event_delivery) AS deliveries`)
    ).rows
  })
}

async function read(inquiryId: string, userId = sales, tenantId = shop, after?: string | null, conn = db) {
  const entry = '@platform/db-repositories/own-inquiry-items'
  const { listOwnInquiryItemsInDb } = await import(entry)
  const before = await versions()
  try {
    return await listOwnInquiryItemsInDb(conn, tenantId, userId, inquiryId, after === undefined ? undefined : { after })
  } finally {
    expect(await versions()).toStrictEqual(before)
  }
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  // All fixture changes, including catalog edits, affect only this disposable PGlite database.
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${shop}','basket-a','Fixture A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${onboarding}','basket-b','Fixture B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','basket-c','Fixture C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, inactive, editor].map((user, n) => `('${user}','basket-${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${shop}','${sales}','SALES'),('${shop}','${owner}','OWNER'),('${shop}','${viewer}','VIEWER'),
      ('${shop}','${inactive}','SALES'),('${shop}','${editor}','EDITOR'),
      ('${onboarding}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO product(id,tenant_id,name_zh,slug) VALUES
      ('${renamed}','${shop}','旧款灯板','panel'),('${removed}','${shop}','支架','mount'),('${inferred}','${shop}','推断产品','other');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,is_test,message) VALUES
      ${[basket, empty, many, transfer].map((q) => `('${q}','${shop}','${sales}','WEB_FORM','NEW',false,'Fixture')`).join(',')},
      ${phases.map((status, i) => `('${id(120 + i)}','${shop}','${sales}','EMAIL','${status}',false,'Stage')`).join(',')},
      ('${otherShop}','${onboarding}','${sales}','WEB_FORM','NEW',false,'New shop'),
      ('${unassigned}','${shop}',NULL,'WEB_FORM','NEW',false,'Unassigned'),
      ('${spam}','${shop}','${sales}','WEB_FORM','SPAM',false,'Spam'),
      ('${trial}','${shop}','${sales}','WEB_FORM','NEW',true,'Practice'),
      ('${readOnly}','${shop}','${viewer}','WEB_FORM','NEW',false,'Viewer'),
      ('${suspended}','${shop}','${inactive}','WEB_FORM','NEW',false,'Inactive'),
      ('${unavailable}','${paused}','${sales}','WEB_FORM','NEW',false,'Paused');
    UPDATE inquiry SET product_ids=ARRAY['${inferred}']::uuid[], buyer_email='sample@example.test' WHERE id IN ('${basket}','${empty}');
    INSERT INTO inquiry_item(id,tenant_id,inquiry_id,product_id,product_name,quantity,unit,position,attributes,note) VALUES
      ('${id(201)}','${shop}','${basket}','${renamed}','${literal}',24,' pcs ',0,'{"finish":"matte"}','Fixture note'),
      ('${id(202)}','${shop}','${basket}','${removed}','Original mount',0.001,'kg',1,'{}',NULL),
      ('${id(203)}','${shop}','${basket}','${renamed}','Second selection',99999999999.999,NULL,2,'{}',NULL),
      ('${id(204)}','${shop}','${basket}',NULL,'No quantity',NULL,NULL,3,'{}',NULL);
    UPDATE product SET name_zh='新款灯板' WHERE id='${renamed}';
    DELETE FROM product WHERE id='${removed}';
    INSERT INTO inquiry_item(id,tenant_id,inquiry_id,position,product_name) VALUES
      ${order
        .toReversed()
        .map((n) => `('${id(n)}','${shop}','${many}',${n >= 900 ? 0 : n >= 700 ? 5 : 99},'Item ${n}')`)
        .join(',')},
      ${range(400, 21)
        .map((n) => `('${id(n)}','${shop}','${transfer}',7,'Item ${n}')`)
        .join(',')},
      ${[...range(104, 7), ...range(120, 6)].map((n) => `('${id(n + 200)}','${n === 104 ? onboarding : n === 110 ? paused : shop}','${id(n)}',0,'Item ${n + 200}')`).join(',')};
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: assigned summaries and the stored basket are separate; a deleted product loses just its link', async () => {
  const summaries = await listAssignedMemberInquiryInboxInDb(db, shop, sales)
  expect(summaries.items.map((row) => row.id)).toEqual(expect.arrayContaining([basket, empty, many]))
  const rows = await db.asTenant({ tenantId: shop, userId: sales, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query('SELECT product_id,product_name,quantity::text AS qty FROM inquiry_item WHERE inquiry_id=$1 ORDER BY position', [basket]),
  )
  expect(rows.rows).toStrictEqual([
    { product_id: renamed, product_name: literal, qty: '24.000' },
    { product_id: null, product_name: 'Original mount', qty: '0.001' },
    { product_id: renamed, product_name: 'Second selection', qty: '99999999999.999' },
    { product_id: null, product_name: 'No quantity', qty: null },
  ])
})

it('returns only selected line snapshots, preserving repeated products, decimals, nulls and literal units', async () => {
  expect(await read(basket)).toStrictEqual({
    items: [
      { id: id(201), productId: renamed, productName: literal, quantity: '24.000', unit: ' pcs ' },
      { id: id(202), productId: null, productName: 'Original mount', quantity: '0.001', unit: 'kg' },
      { id: id(203), productId: renamed, productName: 'Second selection', quantity: '99999999999.999', unit: null },
      { ...line(204), productName: 'No quantity' },
    ],
    nextCursor: null,
  })
  expect(await read(empty)).toStrictEqual({ items: [], nextCursor: null })
})

it('reads all six genuine inquiry stages, including won and lost', async () => {
  for (const i of phases.keys()) expect(await read(id(120 + i))).toStrictEqual({ items: [line(320 + i)], nextCursor: null })
})

it('reads one bounded MEMBER snapshot per page, breaking position ties by ID and stopping at an exact 40', async () => {
  const counts: number[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      expect(ctx).toMatchObject({ actor: 'MEMBER', readOnly: true, tenantId: shop, userId: sales })
      return db.asTenant(ctx, (tx) =>
        fn({
          ...tx,
          async query<R>(sql: string, params?: readonly unknown[]) {
            const result = await tx.query<R>(sql, params)
            counts.push(result.rows.length)
            return result
          },
        }),
      )
    },
  }
  const first = await read(many, sales, shop, null, observed)
  expect(first).toStrictEqual({ items: order.slice(0, 20).map(line), nextCursor: expect.any(String) })
  expect(first.nextCursor.length).toBeGreaterThan(0)
  expect(await read(many, sales, shop, first.nextCursor, observed)).toStrictEqual({ items: order.slice(20).map(line), nextCursor: null })
  expect(counts).toStrictEqual([21, 20])
})

it('continues from the sort key after an earlier insertion, then rechecks ownership after reassignment', async () => {
  const first = await read(transfer)
  expect(first).toStrictEqual({ items: range(400, 20).map(line), nextCursor: expect.any(String) })
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO inquiry_item(id,tenant_id,inquiry_id,position,product_name) VALUES ('${id(399)}','${shop}','${transfer}',0,'Item 399');`)
  expect(await read(transfer, sales, shop, first.nextCursor)).toStrictEqual({ items: [line(420)], nextCursor: null })
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; UPDATE inquiry SET assignee_id='${owner}' WHERE id='${transfer}';`)
  expect(await read(transfer, sales, shop, first.nextCursor)).toBeNull()
  expect(await read(transfer)).toBeNull()
  expect((await read(transfer, owner)).items).toStrictEqual(range(399, 20).map(line))
})

it('limits even shop-wide roles to current assignments and distinguishes no match from an empty basket', async () => {
  for (const q of [id(999), unassigned, spam, trial, otherShop]) expect(await read(q)).toBeNull()
  expect(await read(basket, owner)).toBeNull()
  expect(await read(basket, sales, onboarding)).toBeNull()
  expect(await read(otherShop, sales, onboarding)).toStrictEqual({ items: [line(304)], nextCursor: null })
})

it('requires a usable shop, current membership and both view and reply rights', async () => {
  for (const [q, user, tenant] of [
    [readOnly, viewer, shop],
    [basket, editor, shop],
    [suspended, inactive, shop],
    [otherShop, owner, onboarding],
    [unavailable, sales, paused],
  ] as const)
    await expect(read(q, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
})

it('rejects invalid IDs and malformed page positions', async () => {
  for (const [q, user, tenant, after] of [
    ['bad', sales, shop, null],
    [basket, 'bad', shop, null],
    [basket, sales, 'bad', null],
    [many, sales, shop, 'not a cursor'],
    [many, sales, shop, ''],
  ] as const)
    await expect(read(q, user, tenant, after)).rejects.toMatchObject({ code: 'invalid_input' })
})
