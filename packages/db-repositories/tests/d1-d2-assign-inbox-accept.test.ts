// D1-06 → D4-01 → D2-04 / D2-01 / A2-06. Exercise the SQL handoff, not HTTP or outbound delivery.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const alice = randomUUID()
const bob = randomUUID()
const buyer = 'buyer@example.test'
let fixture: TestDb
let worker: Db
let admin: Db

beforeAll(async () => {
  // The package test script otherwise limits the schema to migrations 0001–0006.
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  worker = createEntryDb(fixture.appDriver, 'worker')
  admin = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${alice}','alice@example.test','Alice'), ('${bob}','bob@example.test','Bob');`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

// Seed only membership and routing. Every inquiry and contact must enter via the repository.
async function desk(first: string, second: string) {
  const tenant = randomUUID()
  const lead = randomUUID()
  const alternate = randomUUID()
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only)
      VALUES ('${tenant}','${tenant}','Synthetic','测试','VN','lighting','1.0',true);
    INSERT INTO membership(id,tenant_id,user_id,role) VALUES
      ('${lead}','${tenant}','${first}','SALES'), ('${alternate}','${tenant}','${second}','SALES');
    INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenant}','ROUND_ROBIN');
    INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES
      ('${tenant}',1,'${lead}'), ('${tenant}',2,'${alternate}');`)
  return tenant
}

function admit(tenantId: string, externalRef: string, buyerEmail = buyer) {
  return createPgDatabaseRepositories(worker).insertInquiryInDb({
    tenantId,
    channel: 'WEB_FORM',
    externalRef,
    buyerName: 'Sample',
    buyerEmail,
    buyerCountry: 'VN',
    message: 'Synthetic request',
  })
}

function receipt(tenantId: string, id: string) {
  return worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    const result = await tx.query<{ contact_id: string; inquiries: number; contacts: number; assignments: number; audits: number }>(
      `SELECT i.contact_id, (SELECT count(*)::int FROM inquiry) AS inquiries, (SELECT count(*)::int FROM contact) AS contacts,
         (SELECT count(*)::int FROM inquiry_event WHERE inquiry_id=i.id AND type='ASSIGN') AS assignments,
         (SELECT count(*)::int FROM audit_log WHERE target_id=i.id AND action='inquiry.auto_assigned') AS audits
       FROM inquiry i JOIN contact c ON c.id=i.contact_id AND c.tenant_id=i.tenant_id
       WHERE i.id=$1 AND c.email=$2`,
      [id, buyer],
    )
    expect(result.rows).toStrictEqual([{ contact_id: expect.any(String), inquiries: 1, contacts: 1, assignments: 1, audits: 1 }])
    return result.rows[0]?.contact_id
  })
}

const inbox = (tenant: string, user: string) => listMemberInquiryInboxInDb(admin, tenant, user)
const summary = (id: string) => [{ id, channel: 'WEB_FORM', status: 'NEW', receivedAtIso: expect.any(String) }]

it('replay after assignment keeps the first contact and consumes no extra round-robin turn', async () => {
  const tenant = await desk(alice, bob)
  const first = await admit(tenant, 'order')
  expect(first.deduplicated).toBe(false)
  const id = first.inquiry.id
  expect(await inbox(tenant, alice)).toStrictEqual([])
  expect(await inbox(tenant, bob)).toStrictEqual([])
  expect(await autoAssignInquiryInDb(worker, tenant, id)).toBe(alice)
  const original = await receipt(tenant, id)

  const retry = await admit(tenant, 'order', 'different@example.test')
  expect(retry).toMatchObject({ deduplicated: true, inquiry: { id, buyerEmail: buyer } })
  expect(await autoAssignInquiryInDb(worker, tenant, retry.inquiry.id)).toBeNull()
  expect(await receipt(tenant, id)).toBe(original)
  expect(await inbox(tenant, alice)).toStrictEqual(summary(id))
  expect(await inbox(tenant, bob)).toStrictEqual([])

  const next = await admit(tenant, 'next')
  expect(await autoAssignInquiryInDb(worker, tenant, next.inquiry.id)).toBe(bob)
  expect(await inbox(tenant, bob)).toStrictEqual(summary(next.inquiry.id))
  expect(await inbox(tenant, alice)).toStrictEqual(summary(id))
})

it('the same buyer, reference and salespeople in two tenants keep separate contacts, assignments and inboxes', async () => {
  const a = await desk(alice, bob)
  const b = await desk(bob, alice)
  const left = await admit(a, 'shared')
  const right = await admit(b, 'shared')
  expect([left.deduplicated, right.deduplicated]).toEqual([false, false])
  const x = left.inquiry.id
  const y = right.inquiry.id
  expect(x).not.toBe(y)
  expect(await autoAssignInquiryInDb(worker, a, y)).toBeNull()
  expect(await autoAssignInquiryInDb(worker, a, x)).toBe(alice)
  expect(await autoAssignInquiryInDb(worker, b, y)).toBe(bob)
  expect(await receipt(a, x)).not.toBe(await receipt(b, y))
  expect(await inbox(a, alice)).toStrictEqual(summary(x))
  expect(await inbox(a, bob)).toStrictEqual([])
  expect(await inbox(b, bob)).toStrictEqual(summary(y))
  expect(await inbox(b, alice)).toStrictEqual([])
})
