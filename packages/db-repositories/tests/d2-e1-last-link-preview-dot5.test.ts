// D2-11 / E1-01. Only preview eligibility changes: never run cleanup or issue either draft.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { type InquiryRetentionCandidate, previewInquiryRetentionInDb } from '@platform/db-repositories/inquiry-retention-preview'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
}, 120000)
afterAll(async () => {
  await fixture?.close()
})

it.each(['QUOTE', 'SAMPLE'] as const)('moving %s first leaves both inquiries protected until the last draft moves', async (firstKind) => {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const worker = createEntryDb(fixture.appDriver, 'worker')
  const admin = createEntryDb(fixture.appDriver, 'admin')
  const member = { tenantId, userId, actor: 'MEMBER' } as const
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${tenantId}','${tenantId}','Fixture company','预览测试','VN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','${userId}@example.test','Fixture owner');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)

  const repository = createPgDatabaseRepositories(worker)
  async function receive(externalRef: string) {
    const result = await repository.insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef,
      buyerName: 'Fixture buyer',
      buyerEmail: 'fixtures@example.test',
      buyerCountry: 'VN',
      message: 'Request for ' + externalRef,
    })
    expect(result.deduplicated).toBe(false)
    return result.inquiry.id
  }

  const a = await receive('earlier catalogue request')
  const b = await receive('revised packing request')
  const inbox = () => listMemberInquiryInboxInDb(admin, tenantId, userId)
  const initialInbox = await inbox()
  expect(initialInbox.map((row) => row.id).sort()).toStrictEqual([a, b].sort())
  const inquiries = () =>
    admin.asTenant(
      { ...member, readOnly: true },
      async (tx) =>
        (
          await tx.query<{ id: string; contact: string; deadline: string }>(
            `SELECT id,contact_id AS contact,pii_purge_after::text AS deadline FROM inquiry WHERE tenant_id=$1 ORDER BY id`,
            [tenantId],
          )
        ).rows,
    )
  const original = await inquiries()
  const left = original.find((row) => row.id === a)
  const right = original.find((row) => row.id === b)
  if (!left?.contact || !right?.contact) throw new Error('Expected two persisted inquiries with a contact')
  expect(right.contact).toBe(left.contact)
  const contact = left.contact
  // Use the later stored deadline even across a UTC date boundary.
  const asOfDate = [left.deadline, right.deadline].sort().at(-1)
  if (!asOfDate) throw new Error('Missing retention deadline')
  const preview = () => previewInquiryRetentionInDb(worker, { tenantId, asOfDate })
  const earlier = { inquiryId: a, purgeAfter: left.deadline }
  const revised = { inquiryId: b, purgeAfter: right.deadline }
  const baseline = await preview()
  expect(baseline).toHaveLength(2)
  expect(baseline).toEqual(expect.arrayContaining([earlier, revised]))

  const first = { id: randomUUID(), kind: firstKind }
  const second = { id: randomUUID(), kind: firstKind === 'QUOTE' ? 'SAMPLE' : 'QUOTE' }
  await admin.asTenant(member, async (tx) => {
    for (const draft of [first, second]) {
      const created = await tx.query(
        `INSERT INTO quote(id,tenant_id,kind,currency,created_by,inquiry_id,contact_id)
         VALUES ($1,$2,$3,'USD',$4,$5,$6)`,
        [draft.id, tenantId, draft.kind, userId, a, contact],
      )
      expect(created.rowCount).toBe(1)
    }
  })

  // Only the merchant edits quote associations. The worker uses the exported read-only preview.
  async function move(id: string) {
    await admin.asTenant(member, async (tx) => {
      const moved = await tx.query(`UPDATE quote SET inquiry_id=$1 WHERE tenant_id=$2 AND id=$3 AND inquiry_id=$4 AND contact_id=$5 AND status='DRAFT'`, [
        b,
        tenantId,
        id,
        a,
        contact,
      ])
      expect(moved.rowCount).toBe(1)
    })
  }

  const snapshot = () =>
    worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const links = await tx.query(`SELECT id,kind,inquiry_id,contact_id,status,number,approved_by,sent_at FROM quote WHERE tenant_id=$1 ORDER BY id`, [
        tenantId,
      ])
      const changes = await tx.query(
        `SELECT (SELECT array_agg(updated_at::text ORDER BY id) FROM quote WHERE tenant_id=$1) AS drafts,
              (SELECT array_agg(updated_at::text ORDER BY id) FROM inquiry WHERE tenant_id=$1) AS requests,
              (SELECT count(*) FROM inquiry_event WHERE tenant_id=$1) AS events,
              (SELECT count(*) FROM audit_log WHERE tenant_id=$1) AS audits`,
        [tenantId],
      )
      return { links: links.rows, changes: changes.rows }
    })

  async function check(firstTarget: string, secondTarget: string, expected: InquiryRetentionCandidate[]) {
    const before = await snapshot()
    const draft = { contact_id: contact, status: 'DRAFT', number: null, approved_by: null, sent_at: null }
    expect(before.links).toHaveLength(2)
    expect(before.links).toEqual(
      expect.arrayContaining([
        { ...draft, ...first, inquiry_id: firstTarget },
        { ...draft, ...second, inquiry_id: secondTarget },
      ]),
    )
    expect(await preview()).toStrictEqual(expected)
    expect(await preview()).toStrictEqual(expected)
    expect(await snapshot()).toStrictEqual(before)
    expect(await inquiries()).toStrictEqual(original)
    expect(await inbox()).toStrictEqual(initialInbox)
  }
  await check(a, a, [revised])
  await move(first.id)
  await check(b, a, [])
  await move(second.id)
  await check(b, b, [earlier])
})
