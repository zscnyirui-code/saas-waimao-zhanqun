// D2-05/09, D3-01/06, E1-01/04. A seller can prepare both drafts without answering or issuing a quote.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { previewOverdueFirstResponses } from '@platform/db-repositories/inquiry-first-response-preview'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { createOwnInquiryQuoteDraftInDb } from '@platform/db-repositories/own-inquiry-quote-draft'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftContextInDb } from '@platform/db-repositories/own-manual-draft-context'
import { discardOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-discard'
import { getLatestOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-read'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it.each(['reply', 'quote'] as const)('preparing the %s first: discarding the reply preserves the quote and overdue inquiry', async (first) => {
  const tenantId = randomUUID()
  const seller = randomUUID()
  const inquiryId = randomUUID()
  const contactId = randomUUID()
  const message = 'Can you quote 120 sets of lamp L-20?'
  // Only seed the starting inbox. Neither draft is seeded, edited with SQL or sent.
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
      VALUES ('${tenantId}','${tenantId}','Fixture Lighting','灯具测试','VN','lighting','1.0','ACTIVE',true);
    INSERT INTO user_account(id,email,display_name) VALUES ('${seller}','${seller}@example.test','Fixture sales');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${seller}','SALES');
    INSERT INTO contact(id,tenant_id,email) VALUES ('${contactId}','${tenantId}','buyer@example.test');
    INSERT INTO inquiry(id,tenant_id,assignee_id,contact_id,channel,message,buyer_email,received_at)
      VALUES ('${inquiryId}','${tenantId}','${seller}','${contactId}','WEB_FORM','${message}','buyer@example.test',now()-interval '3 hours');`)

  const worker = createEntryDb(fixture.appDriver, 'worker')
  // Fresh restricted entries, not one in-memory view shared between operations.
  const member = () => createEntryDb(fixture.appDriver, 'admin')
  const inbox = () => listMemberInquiryInboxInDb(member(), tenantId, seller)
  const original = await inbox()
  expect(original).toStrictEqual([{ id: inquiryId, status: 'NEW', channel: 'WEB_FORM', receivedAtIso: expect.any(String) }])
  const checkPending = async () => {
    expect(await inbox()).toStrictEqual(original)
    expect(await getOwnInquiryMessageInDb(member(), tenantId, seller, inquiryId)).toStrictEqual({ id: inquiryId, message })
    expect(await previewOverdueFirstResponses(worker, { tenantId })).toStrictEqual({ overdueCount: '1' })
  }
  await checkPending()

  const draft = { language: 'en', subject: 'Lamp L-20', body: 'Thanks for your request.\nWhich destination port should we use?' }
  const replyInput = { ...draft, inquiryId, idempotencyKey: randomUUID() }
  const quoteInput = { inquiryId, currency: 'USD', idempotencyKey: randomUUID() }
  const save = () => saveOwnManualDraftInDb(member(), tenantId, seller, replyInput)
  const create = () => createOwnInquiryQuoteDraftInDb(member(), tenantId, seller, quoteInput)
  const quoteFirst = first === 'quote' ? await create() : null
  const reply = await save()
  const quote = quoteFirst ?? (await create())
  expect(reply).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  expect(quote).toStrictEqual({ id: expect.any(String), status: 'DRAFT' })
  expect(await save()).toStrictEqual(reply)
  expect(await create()).toStrictEqual(quote)
  await checkPending()

  const resume = () => getLatestOwnManualDraftInDb(member(), tenantId, seller, inquiryId)
  const context = () => getOwnManualDraftContextInDb(member(), tenantId, seller, inquiryId, reply.id)
  const reopened = await resume()
  expect(reopened).toStrictEqual({ id: reply.id, ...draft })
  if (!reopened) throw new Error('Reply must be available before discard')
  expect(await context()).toStrictEqual({ inquiry: { id: inquiryId, message }, draft: reopened })

  // Independent read-only observations: retries alone would not reveal a second row or an accidental send.
  const inspect = () =>
    worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const quotes = await tx.query(
        `SELECT id, inquiry_id, contact_id, created_by, currency, status, number, approved_by, sent_at,
           public_token_hash, total_minor::text AS total, xmin::text AS revision_token FROM quote WHERE tenant_id=$1`,
        [tenantId],
      )
      const replies = await tx.query(`SELECT id,inquiry_id,status,sent_at FROM reply_draft WHERE tenant_id=$1`, [tenantId])
      const audit = await tx.query(`SELECT action FROM audit_log WHERE tenant_id=$1 AND actor_id=$2 ORDER BY action`, [tenantId, seller])
      const effects = await tx.query(
        `SELECT
       (SELECT count(*)::int FROM quote_line WHERE tenant_id=$1) AS lines,
       (SELECT count(*)::int FROM quote_version WHERE tenant_id=$1) AS versions,
       (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS messages,
       (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events,
       (SELECT count(*)::int FROM payment_request WHERE tenant_id=$1) AS payments,
       (SELECT first_replied_at FROM inquiry WHERE tenant_id=$1 AND id=$2) AS first_reply`,
        [tenantId, inquiryId],
      )
      return { quotes: quotes.rows, replies: replies.rows, audit: audit.rows, effects: effects.rows }
    })
  const both = await inspect()
  expect(both).toStrictEqual({
    quotes: [
      {
        id: quote.id,
        inquiry_id: inquiryId,
        contact_id: contactId,
        created_by: seller,
        currency: 'USD',
        status: 'DRAFT',
        number: null,
        approved_by: null,
        sent_at: null,
        public_token_hash: null,
        total: '0',
        revision_token: expect.any(String),
      },
    ],
    replies: [{ id: reply.id, inquiry_id: inquiryId, status: 'DRAFT', sent_at: null }],
    audit: [{ action: 'quote.created' }, { action: 'reply_draft.create' }],
    effects: [{ lines: 0, versions: 0, messages: 0, events: 0, payments: 0, first_reply: null }],
  })
  const discard = () =>
    discardOwnManualDraftInDb(member(), tenantId, seller, {
      inquiryId,
      draftId: reopened.id,
      expectedLanguage: reopened.language,
      expectedSubject: reopened.subject,
      expectedBody: reopened.body,
    })
  const discarded = await discard()
  expect(discarded).toStrictEqual({ id: reply.id, status: 'DISCARDED' })
  expect(await discard()).toStrictEqual(discarded)
  expect(await resume()).toBeNull()
  expect(await context()).toBeNull()
  expect(await create()).toStrictEqual(quote)
  await checkPending()
  expect(await inspect()).toStrictEqual({
    ...both,
    replies: [{ id: reply.id, inquiry_id: inquiryId, status: 'DISCARDED', sent_at: null }],
    audit: [...both.audit, { action: 'reply_draft.discard' }],
  })
})
