// D1-08 / D2-05 / D3-06: offline outbound-message state transitions, not an email provider or A6 notification test.
import { randomUUID } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { previewOverdueFirstResponses } from '@platform/db-repositories/inquiry-first-response-preview'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

let fixture: TestDb
let worker: Db
let admin: Db

beforeAll(async () => {
  // The package's default test range stops at 0006. Use the real 0540 and 1003 triggers together.
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  worker = createEntryDb(fixture.appDriver, 'worker')
  admin = createEntryDb(fixture.appDriver, 'admin')
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})

async function scenario() {
  const tenant = randomUUID()
  const peer = randomUUID()
  const seller = randomUUID()
  const inquiry = randomUUID()
  // A has two overdue requests under its 30 min target; B has one under the default 2 h target.
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenant}','${tenant}','Synthetic A','甲','VN','lighting','1.0'),
      ('${peer}','${peer}','Synthetic B','乙','VN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${seller}','${seller}@example.test','Synthetic seller');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenant}','${seller}','SALES');
    INSERT INTO inquiry_setting(tenant_id,first_response_target_minutes) VALUES ('${tenant}',30);
    INSERT INTO inquiry(id,tenant_id,channel,message,buyer_email,received_at) VALUES
      ('${inquiry}','${tenant}','WEB_FORM','Items','buyer@example.test',now()-interval '1 hour'),
      (gen_random_uuid(),'${tenant}','WEB_FORM','Samples','other@example.test',now()-interval '3 hours'),
      (gen_random_uuid(),'${peer}','WEB_FORM','Items','buyer@example.test',now()-interval '3 hours');`)

  async function checkCounts(expected: '1' | '2') {
    await expect(previewOverdueFirstResponses(worker, { tenantId: tenant })).resolves.toStrictEqual({ overdueCount: expected })
    await expect(previewOverdueFirstResponses(worker, { tenantId: peer })).resolves.toStrictEqual({ overdueCount: '1' })
  }
  await checkCounts('2')
  return { tenant, seller, inquiry, checkCounts }
}

function delivery<T>(tenantId: string, action: (tx: Tx) => Promise<T>) {
  return worker.asSystem({ tenantId, workflowKey: 'mail.delivery', runId: randomUUID() }, action)
}

async function sent(tx: Tx, message: string) {
  const { rows } = await tx.query<{ at: string }>(
    `UPDATE outbound_message SET status='SENT',provider='fixture',provider_message_id=id::text
      WHERE tenant_id=$1 AND id=$2 RETURNING sent_at::text AS at`,
    [tx.tenantId, message],
  )
  const at = rows[0]?.at
  if (!at) throw new Error('Expected a persisted send timestamp')
  return at
}

async function state(tx: Tx, message: string) {
  const { rows } = await tx.query(
    `SELECT o.status AS outbound, d.status AS draft, i.status AS inquiry, i.first_replied_at::text AS first
       FROM outbound_message o JOIN inquiry i ON i.tenant_id=o.tenant_id AND i.id=o.inquiry_id
       LEFT JOIN reply_draft d ON d.tenant_id=o.tenant_id AND d.id=o.reply_draft_id
       WHERE o.tenant_id=$1 AND o.id=$2`,
    [tx.tenantId, message],
  )
  return rows[0]
}

it('an automatic receipt can reach SENT without clearing an overdue inquiry for either merchant', async () => {
  const { tenant, inquiry, checkCounts } = await scenario()
  const receipt = randomUUID()
  await delivery(tenant, async (tx) => {
    await tx.query(
      `INSERT INTO outbound_message(id,tenant_id,inquiry_id,kind,from_email,to_email,subject,body_text,idempotency_key)
      VALUES ($1,$2,$3,'RECEIPT','inbox@example.test','buyer@example.test','Received','Thank you',$4)`,
      [receipt, tenant, inquiry, receipt],
    )
    await sent(tx, receipt)
  })
  expect(await delivery(tenant, (tx) => state(tx, receipt))).toStrictEqual({ outbound: 'SENT', draft: null, inquiry: 'NEW', first: null })
  await checkCounts('2')
})

it('only a committed, member-approved REPLY handoff changes the SLA preview, exactly once across rollback, retry and delivery', async () => {
  const { tenant, seller, inquiry, checkCounts } = await scenario()
  const draft = randomUUID()
  const reply = randomUUID()
  const member = { tenantId: tenant, userId: seller, actor: 'MEMBER' } as const
  await admin.asTenant(member, (tx) =>
    tx.query(
      `INSERT INTO reply_draft(id,tenant_id,inquiry_id,author_type,language,body,created_by)
      VALUES ($1,$2,$3,'USER','en','Which model?',$4)`,
      [draft, tenant, inquiry, seller],
    ),
  )
  await admin.asTenant(member, (tx) =>
    tx.query(
      `INSERT INTO outbound_message(id,tenant_id,inquiry_id,reply_draft_id,kind,from_email,to_email,subject,body_text,idempotency_key,approved_by,approved_at)
      VALUES ($1,$2,$3,$4,'REPLY','inbox@example.test','buyer@example.test','Items','Which model?',$5,$6,now())`,
      [reply, tenant, inquiry, draft, reply, seller],
    ),
  )

  // The draft is already marked SENT at approval. That does not mean a provider has accepted the message.
  const queued = { outbound: 'QUEUED', draft: 'SENT', inquiry: 'NEW', first: null }
  const current = () => delivery(tenant, (tx) => state(tx, reply))
  expect(await current()).toStrictEqual(queued)
  await checkCounts('2')

  const interruption = new Error('Synthetic interruption before commit')
  await expect(
    delivery(tenant, async (tx) => {
      const first = await sent(tx, reply)
      expect(await state(tx, reply)).toStrictEqual({ ...queued, outbound: 'SENT', first })
      throw interruption
    }),
  ).rejects.toBe(interruption)
  expect(await current()).toStrictEqual(queued)
  await checkCounts('2')

  const first = await delivery(tenant, (tx) => sent(tx, reply))
  expect(await current()).toStrictEqual({ ...queued, outbound: 'SENT', first })
  await checkCounts('1')
  expect(await delivery(tenant, (tx) => sent(tx, reply))).toBe(first)
  expect(await current()).toStrictEqual({ ...queued, outbound: 'SENT', first })
  await checkCounts('1')
  await delivery(tenant, (tx) => tx.query("UPDATE outbound_message SET status='DELIVERED' WHERE tenant_id=$1 AND id=$2", [tenant, reply]))
  expect(await current()).toStrictEqual({ ...queued, outbound: 'DELIVERED', first })
  await checkCounts('1')
})
