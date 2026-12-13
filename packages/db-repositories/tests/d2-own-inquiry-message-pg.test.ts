// D2-02/08, A2-02/06: open an assigned summary to read the original inquiry before replying.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d2020000-0000-4000-8000-${String(n).padStart(12, '0')}`
const shop = id(1),
  onboarding = id(2),
  paused = id(3)
const sales = id(10),
  owner = id(11),
  viewer = id(12),
  inactive = id(13),
  editor = id(14)
const first = id(100),
  second = id(101),
  moved = id(102),
  unassigned = id(103),
  trial = id(104),
  spam = id(105)
const viewOnly = id(106),
  suspended = id(107),
  elsewhere = id(108),
  frozen = id(109)
const original = '  樣品 📦\nCo\u0302té bleu ?\n尺寸 15 × 30 cm  '
let fixture: TestDb
let db: Db
let initialIds: string[]
let baseline: Awaited<ReturnType<typeof snapshot>>

async function read(inquiryId: string, userId = sales, tenantId = shop, conn = db) {
  const entry = '@platform/db-repositories/own-inquiry-message'
  const { getOwnInquiryMessageInDb } = await import(entry)
  return getOwnInquiryMessageInDb(conn, tenantId, userId, inquiryId)
}

async function assigned(userId: string) {
  return (await listAssignedMemberInquiryInboxInDb(db, shop, userId)).items.map((row) => row.id).sort()
}

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT (id, xmin::text)::text FROM inquiry ORDER BY id) AS versions,
      (SELECT count(*)::int FROM inquiry_event) AS history,
      (SELECT count(*)::int FROM audit_log) AS logs,
      (SELECT count(*)::int FROM reply_draft) AS drafts,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  // Disposable synthetic fixtures. The repository calls below use the normal member entry.
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${shop}','message-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${onboarding}','message-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true),
      ('${paused}','message-c','Synthetic C','丙','CN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer, inactive, editor].map((user, n) => `('${user}','rep${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${shop}','${sales}','SALES'),('${shop}','${owner}','OWNER'),('${shop}','${viewer}','VIEWER'),
      ('${shop}','${inactive}','SALES'),('${shop}','${editor}','EDITOR'),('${onboarding}','${sales}','SALES'),('${paused}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,status,is_test,message) VALUES
      ('${first}','${shop}','${sales}','WEB_FORM','NEW',false,'${original}'),
      ('${second}','${shop}','${sales}','EMAIL','IN_PROGRESS',false,'What colours are available?'),
      ('${moved}','${shop}','${sales}','WEB_FORM','NEW',false,'Samples for display'),
      ('${unassigned}','${shop}',NULL,'WEB_FORM','NEW',false,'No assignment'),
      ('${trial}','${shop}','${sales}','WEB_FORM','NEW',true,'Practice'),
      ('${spam}','${shop}','${sales}','WEB_FORM','SPAM',false,'Spam'),
      ('${viewOnly}','${shop}','${viewer}','WEB_FORM','NEW',false,'View only'),
      ('${suspended}','${shop}','${inactive}','WEB_FORM','NEW',false,'Inactive member'),
      ('${elsewhere}','${onboarding}','${sales}','WEB_FORM','NEW',false,'Which finishes?'),
      ('${frozen}','${paused}','${sales}','WEB_FORM','NEW',false,'Paused shop');
    UPDATE inquiry SET translations='{"en":{"message":"Translated text","summary":"Summary"}}' WHERE id='${first}';`)
  initialIds = await assigned(sales)
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    UPDATE inquiry SET assignee_id='${owner}' WHERE id='${moved}';
    UPDATE membership SET status='SUSPENDED', suspended_at=now() WHERE user_id='${inactive}';
    UPDATE tenant SET status='SUSPENDED' WHERE id='${paused}';`)
  baseline = await snapshot()
}, 120_000)

afterEach(async () => {
  expect(await snapshot()).toStrictEqual(baseline)
})
afterAll(async () => {
  await fixture?.close()
})

it('control: assigned summaries track transfers; a viewer sees a summary but cannot reply', async () => {
  expect(initialIds).toStrictEqual([first, second, moved])
  expect(await assigned(sales)).toStrictEqual([first, second])
  expect(await assigned(owner)).toStrictEqual([moved])
  expect(await assigned(viewer)).toStrictEqual([viewOnly])
  const rights = await db.asTenant({ tenantId: shop, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view, app_member_can($1,'inquiry.reply','write') AS reply`, [shop]),
  )
  expect(rights.rows).toStrictEqual([{ view: true, reply: false }])
  expect(baseline).toMatchObject([{ drafts: 0, messages: 0, events: 0, deliveries: 0 }])
})

it('reads a selected summary in one read-only member query, keeping only the ID and literal original message', async () => {
  const scopes: TenantCtx[] = []
  const counts: number[] = []
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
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
  const ids = await assigned(sales)
  if (!ids[0] || !ids[1]) throw new Error('expected both assigned inquiries')
  expect(await read(ids[0], sales, shop, observed)).toStrictEqual({ id: first, message: original })
  expect(scopes).toMatchObject([{ tenantId: shop, userId: sales, actor: 'MEMBER', readOnly: true }])
  expect(counts).toStrictEqual([1])
  expect(await read(ids[1])).toStrictEqual({ id: second, message: 'What colours are available?' })
})

it('uses the current assignment after a transfer, even for roles with shop-wide visibility', async () => {
  expect(await read(moved)).toBeNull()
  expect(await read(moved, owner)).toStrictEqual({ id: moved, message: 'Samples for display' })
  expect(await read(first, owner)).toBeNull()
})

it('respects the selected shop for a member of both an active and an onboarding shop', async () => {
  expect(await read(elsewhere, sales, onboarding)).toStrictEqual({ id: elsewhere, message: 'Which finishes?' })
  expect(await read(first, sales, onboarding)).toBeNull()
  expect(await read(elsewhere)).toBeNull()
})

it('returns null for missing, unassigned, test and spam inquiries within an authorized session', async () => {
  for (const question of [id(999), unassigned, trial, spam]) expect(await read(question)).toBeNull()
})

it('requires a current member, view and reply rights and an available shop', async () => {
  for (const [question, user, tenant] of [
    [viewOnly, viewer, shop],
    [first, editor, shop],
    [suspended, inactive, shop],
    [elsewhere, owner, onboarding],
    [frozen, sales, paused],
  ] as const)
    await expect(read(question, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
})

it('validates all three UUID inputs', async () => {
  for (const [question, user, tenant] of [
    ['bad', sales, shop],
    [first, 'bad', shop],
    [first, sales, 'bad'],
  ] as const) {
    await expect(read(question, user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
  }
})
