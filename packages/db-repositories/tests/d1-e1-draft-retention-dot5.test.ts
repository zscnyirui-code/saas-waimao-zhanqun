// D1-06 / D4-01 / E1-01 / D2-11: a draft protects its own inquiry, not the entire buyer.
// Only the retention preview runs. No cleanup, issuance, provider or external communication.
import { randomUUID } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { previewInquiryRetentionInDb } from '@platform/db-repositories/inquiry-retention-preview'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

let fixture: TestDb
let worker: Db
let admin: Db

beforeAll(async () => {
  // Include both the D4 contact link and the 0950 cross-domain foreign keys.
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  worker = createEntryDb(fixture.appDriver, 'worker')
  admin = createEntryDb(fixture.appDriver, 'admin')
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})

async function merchant() {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const member = { tenantId, userId, actor: 'MEMBER' } as const
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${tenantId}','${tenantId}','Synthetic company','测试商户','VN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','${userId}@example.test','Synthetic owner');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)

  const repo = createPgDatabaseRepositories(worker)
  const admit = (externalRef: string) =>
    repo.insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef,
      buyerName: 'Synthetic buyer',
      buyerEmail: 'buyer@example.test',
      buyerCountry: 'SG',
      message: `Request for ${externalRef}`,
    })
  async function receive(reference: string) {
    const { inquiry, deduplicated } = await admit(reference)
    expect(deduplicated).toBe(false)
    const { rows } = await admin.asTenant({ ...member, readOnly: true }, (tx) =>
      tx.query<{ contact: string | null; deadline: string }>(
        `SELECT contact_id AS contact,pii_purge_after::text AS deadline FROM inquiry WHERE tenant_id=$1 AND id=$2`,
        [tenantId, inquiry.id],
      ),
    )
    const record = rows[0]
    if (!record?.contact) throw new Error('Expected a persisted contact from the inquiry repository')
    return { reference, contact: record.contact, candidate: { inquiryId: inquiry.id, purgeAfter: record.deadline } }
  }

  const inbox = async () => (await listMemberInquiryInboxInDb(admin, tenantId, userId)).map((row) => row.id).sort()
  const preview = (asOfDate: string) => previewInquiryRetentionInDb(worker, { tenantId, asOfDate })
  const drafts = async (tx: Tx) =>
    (await tx.query('SELECT inquiry_id,contact_id,status,approved_by,number,sent_at FROM quote WHERE tenant_id=$1', [tenantId])).rows
  const createDraft = (id: string, checkBeforeCommit?: (tx: Tx) => Promise<void>) =>
    admin.asTenant(member, async (tx) => {
      const result = await tx.query(
        `INSERT INTO quote(tenant_id,kind,currency,created_by,inquiry_id,contact_id)
         SELECT tenant_id,'QUOTE','USD',$3,id,contact_id FROM inquiry WHERE tenant_id=$1 AND id=$2`,
        [tenantId, id, userId],
      )
      expect(result.rowCount).toBe(1)
      await checkBeforeCommit?.(tx)
    })
  return { admit, receive, inbox, preview, createDraft, drafts, savedDrafts: () => admin.asTenant({ ...member, readOnly: true }, drafts) }
}

it.each(['first', 'second'] as const)('only the committed draft for the %s inquiry changes the retention preview', async (selection) => {
  const a = await merchant()
  const b = await merchant()
  const first = await a.receive('lamps')
  const second = await a.receive('brackets')
  const target = selection === 'first' ? first : second
  const sibling = selection === 'first' ? second : first
  const peer = await b.receive(target.reference)
  expect(target.contact).toBe(sibling.contact)
  expect(peer.contact).not.toBe(target.contact)
  const id = target.candidate.inquiryId
  const ids = [id, sibling.candidate.inquiryId].sort()
  expect(new Set([...ids, peer.candidate.inquiryId]).size).toBe(3)
  expect(await a.inbox()).toStrictEqual(ids)
  expect(await b.inbox()).toStrictEqual([peer.candidate.inquiryId])

  // Use the actual stored deadlines even when two inserts straddle UTC midnight.
  const due = [first.candidate.purgeAfter, second.candidate.purgeAfter, peer.candidate.purgeAfter].sort().at(-1)
  if (!due) throw new Error('Missing retention deadline')
  const before = await a.preview(due)
  expect(before).toHaveLength(2)
  expect(before).toEqual(expect.arrayContaining([first.candidate, second.candidate]))
  expect(await b.preview(due)).toStrictEqual([peer.candidate])
  const draft = { inquiry_id: id, contact_id: target.contact, status: 'DRAFT', approved_by: null, number: null, sent_at: null }
  const interrupted = new Error('Synthetic interruption before commit')
  await expect(
    a.createDraft(id, async (tx) => {
      expect(await a.drafts(tx)).toStrictEqual([draft])
      throw interrupted
    }),
  ).rejects.toBe(interrupted)
  expect(await a.savedDrafts()).toStrictEqual([])
  expect(await a.preview(due)).toStrictEqual(before)

  await a.createDraft(id)
  expect(await a.preview(due)).toStrictEqual([sibling.candidate])
  expect(await a.admit(target.reference)).toMatchObject({ deduplicated: true, inquiry: { id } })
  expect(await a.preview(due)).toStrictEqual([sibling.candidate])
  expect(await a.savedDrafts()).toStrictEqual([draft])
  expect(await a.inbox()).toStrictEqual(ids)
  expect(await b.preview(due)).toStrictEqual([peer.candidate])
  expect(await b.savedDrafts()).toStrictEqual([])
  expect(await b.inbox()).toStrictEqual([peer.candidate.inquiryId])
})
