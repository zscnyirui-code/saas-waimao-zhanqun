// D3-05/06/10 and A2-06: offline member projection, not an external delivery or HTTP test.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d3050000-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = id(1),
  second = id(2)
const owner = id(10),
  rep = id(11),
  viewer = id(12),
  finance = id(13)
const member = (userId: string) => ({ tenantId: tenant, userId, actor: 'MEMBER' }) as const
const draft = (n: number) => id(1000 - n)
const message = (n: number) => id(2000 + n)
const initial = '2026-01-01T00:00:00.123100Z'
const exact = '2026-01-01T00:00:00.123101Z'
const cases = ['QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED', 'FAILED'] as const
const storedTimes = new Map<number, string | null>()
let fixture: TestDb
let db: Db

async function latest(inquiryId: string, userId = rep, tenantId = tenant, connection = db) {
  const entry = '@platform/db-repositories/own-reply-delivery'
  const { getLatestOwnReplyDeliveryInDb } = await import(entry)
  return getLatestOwnReplyDeliveryInDb(connection, tenantId, userId, inquiryId)
}

async function approve(n: number, inquiryId: string, approvedAt = initial, approver = rep, author = owner) {
  await db.asTenant(member(author), (tx) =>
    tx.query(
      `INSERT INTO reply_draft (id,tenant_id,inquiry_id,author_type,language,body,created_by)
       VALUES ($1,$2,$3,'USER','en','Which sample?',$4)`,
      [draft(n), tenant, inquiryId, author],
    ),
  )
  await db.asTenant(member(approver), (tx) =>
    tx.query(
      `INSERT INTO outbound_message(id,tenant_id,inquiry_id,reply_draft_id,kind,from_email,to_email,subject,body_text,idempotency_key,approved_by,approved_at)
       VALUES ($1,$2,$3,$4,'REPLY','sender@example.test','buyer@example.test','Samples','Which sample?',$5,$6,$7)`,
      [message(n), tenant, inquiryId, draft(n), message(n), approver, approvedAt],
    ),
  )
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  const worker = createEntryDb(fixture.appDriver, 'worker')
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only) VALUES
      ('${tenant}','reply-a','Test A','甲','CN','lighting','1.0',true),
      ('${second}','reply-b','Test B','乙','CN','lighting','1.0',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, rep, viewer, finance].map((user, i) => `('${user}','seller${i}@example.test','Seller ${i}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${tenant}','${owner}','OWNER'),('${tenant}','${rep}','SALES'),
      ('${tenant}','${viewer}','VIEWER'),('${tenant}','${finance}','FINANCE'),
      ('${second}','${rep}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${Array.from({ length: 14 }, (_, i) => `('${id(i + 100)}','${tenant}','${rep}','WEB_FORM','Samples','buyer@example.test',${i === 11})`).join(',')};`)

  for (const [n, status] of cases.entries()) {
    await approve(n, id(100 + n))
    await worker.asSystem({ tenantId: tenant, workflowKey: 'mail.delivery', runId: message(n) }, async (tx) => {
      // FAILED is possible before or after the handoff. The trigger alone sets sent_at.
      const handed = ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'].includes(status) || n === 7
      if (handed)
        await tx.query(
          `UPDATE outbound_message SET status='SENT',provider='fixture',provider_message_id=id::text
          WHERE tenant_id=$1 AND id=$2`,
          [tenant, message(n)],
        )
      if (status !== 'QUEUED' && status !== 'SENT')
        await tx.query(`UPDATE outbound_message SET status=$3,failure_reason=$4 WHERE tenant_id=$1 AND id=$2`, [
          tenant,
          message(n),
          status,
          status === 'DELIVERED' ? null : 'Synthetic mail event',
        ])
      const { rows } = await tx.query<{ at: string | null }>(`SELECT sent_at::text AS at FROM outbound_message WHERE tenant_id=$1 AND id=$2`, [
        tenant,
        message(n),
      ])
      const at = rows[0]?.at
      if (at === undefined) throw new Error('Missing fixture outbox entry')
      storedTimes.set(n, at === null ? null : new Date(at).toISOString())
    })
  }
  // The last inserted message is a colleague's approval of the rep's draft.
  // Older message 20 sorts first by UUID; drafts have opposite ordering to messages.
  await approve(20, id(108))
  await approve(22, id(108), exact)
  await approve(21, id(108), exact)
  await approve(23, id(108), '2026-01-02T00:00:00Z', owner, rep)
  await worker.asSystem({ tenantId: tenant, workflowKey: 'mail.delivery', runId: message(30) }, async (tx) => {
    for (const kind of ['RECEIPT', 'FORWARD']) {
      await tx.query(
        `INSERT INTO outbound_message(tenant_id,inquiry_id,kind,from_email,to_email,subject,body_text,idempotency_key)
        VALUES ($1,$2,$3,'sender@example.test','buyer@example.test','Record','Synthetic record',$4)`,
        [tenant, id(109), kind, `fixture-automatic-${kind}`],
      )
    }
  })
  for (const n of [110, 111, 112]) await approve(n, id(n))
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    UPDATE inquiry SET status='SPAM' WHERE id='${id(110)}';
    UPDATE inquiry SET assignee_id='${owner}' WHERE id='${id(112)}';`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: approving a draft is different from handing off the queued message', async () => {
  const result = await db.asTenant({ ...member(rep), readOnly: true }, (tx) =>
    tx.query(
      `SELECT d.status AS draft,o.status AS delivery FROM outbound_message o
      JOIN reply_draft d ON d.id=o.reply_draft_id AND d.tenant_id=o.tenant_id WHERE o.tenant_id=$1 AND o.id=$2`,
      [tenant, message(0)],
    ),
  )
  expect(result.rows).toStrictEqual([{ draft: 'SENT', delivery: 'QUEUED' }])
  expect([...storedTimes.values()].map((x) => x !== null)).toStrictEqual([false, true, true, true, true, false, false, true])
})

it('returns the exact seven states and nullable actual handoff time, without provider data, payloads or failure detail', async () => {
  for (const [n, status] of cases.entries()) {
    expect(await latest(id(100 + n))).toStrictEqual({ replyDraftId: draft(n), status, sentAtIso: storedTimes.get(n) })
  }
})

it('filters by approver, not author, then picks the latest precise approval and smallest tied message ID', async () => {
  expect(await latest(id(108))).toStrictEqual({ replyDraftId: draft(21), status: 'QUEUED', sentAtIso: null })
  expect(await latest(id(108), owner)).toStrictEqual({ replyDraftId: draft(23), status: 'QUEUED', sentAtIso: null })
  expect(await latest(id(100), owner)).toBeNull()
})

it('uses one read-only MEMBER statement for both visibility and delivery', async () => {
  const scopes: TenantCtx[] = []
  let count = 0
  const observed: Db = {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, (tx) =>
        fn({
          ...tx,
          query<R>(sql: string, params?: readonly unknown[]) {
            count++
            return tx.query<R>(sql, params)
          },
        }),
      )
    },
  }
  expect(await latest(id(100), rep, tenant, observed)).toStrictEqual({ replyDraftId: draft(0), status: 'QUEUED', sentAtIso: null })
  expect(scopes).toMatchObject([{ ...member(rep), readOnly: true }])
  expect(count).toBe(1)
})

it('returns null for automatic mail, spam, test entries, empty records and other tenant inboxes', async () => {
  for (const n of [109, 110, 111, 113, 999]) expect(await latest(id(n))).toBeNull()
  expect(await latest(id(100), rep, second)).toBeNull()
})

it('reflects current sales assignment and team visibility rather than visibility at approval', async () => {
  const change = (value: boolean) =>
    fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    UPDATE tenant SET sales_sees_own_inquiries_only=${value} WHERE id='${tenant}';`)
  expect(await latest(id(112))).toBeNull()
  try {
    await change(false)
    expect(await latest(id(112))).toStrictEqual({ replyDraftId: draft(112), status: 'QUEUED', sentAtIso: null })
  } finally {
    await change(true)
  }
})

it('requires active membership and reply permission even for roles with inquiry read access', async () => {
  for (const user of [viewer, finance]) await expect(latest(id(100), user)).rejects.toMatchObject({ code: 'forbidden' })
  const suspend = (on: boolean) =>
    fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    UPDATE membership SET status='${on ? 'SUSPENDED' : 'ACTIVE'}',suspended_at=${on ? 'now()' : 'NULL'}
    WHERE tenant_id='${tenant}' AND user_id='${rep}';`)
  try {
    await suspend(true)
    await expect(latest(id(100))).rejects.toMatchObject({ code: 'forbidden' })
  } finally {
    await suspend(false)
  }
})

it('reports missing inquiry or session UUIDs as invalid input', async () => {
  for (const [q, u, t] of [
    ['', rep, tenant],
    [id(100), '', tenant],
    [id(100), rep, ''],
  ] as const)
    await expect(latest(q, u, t)).rejects.toMatchObject({ code: 'invalid_input' })
})
