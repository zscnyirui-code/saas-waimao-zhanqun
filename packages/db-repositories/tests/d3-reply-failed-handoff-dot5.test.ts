// D2-04/05, D3-02/05/06. Approval and delivery are constrained SQL fixtures.
// No HTTP reply writer, transport, customer mailbox or provider is involved.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { getLatestOwnReplyDeliveryInDb } from '@platform/db-repositories/own-reply-delivery'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('distinguishes two failed replies on one inquiry by the approver and the durable handoff, not draft finalization', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const tenantId = randomUUID()
    const owner = randomUUID()
    const sales = randomUUID()
    const ruleMember = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','sample-led','Sample LED','示例灯具','CN','lighting','1.0',true);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${sales}','sales@example.test','Sales'), ('${owner}','owner@example.test','Owner');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        ('${ruleMember}','${tenantId}','${sales}','SALES'), (gen_random_uuid(),'${tenantId}','${owner}','OWNER');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenantId}',1,'${ruleMember}');`)

    const buyerEmail = 'buyer@example.test'
    const { inquiry, deduplicated } = await createPgDatabaseRepositories(worker).insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef: 'sample-mounting',
      buyerEmail,
      buyerName: 'Fixture Buyer',
      buyerCountry: 'ES',
      message: 'Which mounting guide should I use for a sample lamp?',
    })
    expect(deduplicated).toBe(false)
    expect(await autoAssignInquiryInDb(worker, tenantId, inquiry.id)).toBe(sales)
    const inbox = (userId: string) => listMemberInquiryInboxInDb(admin, tenantId, userId)
    const [assigned] = await inbox(sales)
    if (!assigned) throw new Error('Missing assigned inquiry')
    const inquiryId = assigned.id
    expect(inquiryId).toBe(inquiry.id)
    expect(await inbox(owner)).toStrictEqual([assigned])
    const member = (userId: string) => ({ tenantId, actor: 'MEMBER', userId }) as const
    const own = (userId: string) => getLatestOwnReplyDeliveryInDb(admin, tenantId, userId, inquiryId)
    const first = () =>
      worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<{ at: string | null }>('SELECT first_replied_at::text AS at FROM inquiry WHERE tenant_id=$1 AND id=$2', [
          tenantId,
          inquiryId,
        ])
        return rows[0]?.at
      })

    async function saveDraft(userId: string, body: string, pending: boolean) {
      const draftId = randomUUID()
      const fields = pending ? [{ key: 'mount', kind: 'OTHER', label: 'Mounting type' }] : []
      await admin.asTenant(member(userId), (tx) =>
        tx.query(
          `INSERT INTO reply_draft(id, tenant_id, inquiry_id, author_type, language, body, pending_fields, created_by)
           VALUES ($1,$2,$3,'USER','en',$4,$5::jsonb,$6)`,
          [draftId, tenantId, inquiryId, body, JSON.stringify(fields), userId],
        ),
      )
      return draftId
    }

    // Approve the saved text, not a second copy of the body supplied by this test.
    async function approve(userId: string, draftId: string) {
      const id = randomUUID()
      await admin.asTenant(member(userId), async (tx) => {
        const { rows } = await tx.query(
          `INSERT INTO outbound_message(id,tenant_id,inquiry_id,reply_draft_id,kind,from_email,to_email,subject,body_text,idempotency_key,approved_by,approved_at)
           SELECT $1,tenant_id,inquiry_id,id,'REPLY','sales@example.test',$2,'Mounting guide',body,$3,$4,now()
             FROM reply_draft WHERE tenant_id=$5 AND inquiry_id=$6 AND id=$7 AND created_by=$4
             AND status='DRAFT' AND pending_fields='[]'::jsonb RETURNING id`,
          [id, buyerEmail, 'fixture-' + id, userId, tenantId, inquiryId, draftId],
        )
        expect(rows).toStrictEqual([{ id }])
      })
      return id
    }
    async function mailEvent(id: string, status: 'SENT' | 'FAILED') {
      return worker.asSystem({ tenantId, workflowKey: 'mail.delivery', runId: randomUUID() }, async (tx) => {
        const change =
          status === 'SENT' ? "status='SENT', provider='fixture', provider_message_id=id::text" : "status='FAILED', failure_reason='Fixture mail event'"
        const { rows } = await tx.query<{ at: string | null }>(
          `UPDATE outbound_message SET ${change} WHERE tenant_id=$1 AND inquiry_id=$2 AND id=$3 RETURNING sent_at::text AS at`,
          [tenantId, inquiryId, id],
        )
        return rows[0]?.at
      })
    }

    const salesDraft = await saveDraft(sales, 'Please confirm [mount].', true)
    const update = await admin.asTenant(member(sales), (tx) =>
      tx.query(
        `UPDATE reply_draft SET body='Do you need the wall or ceiling guide?', pending_fields='[]'
      WHERE tenant_id=$1 AND inquiry_id=$2 AND id=$3 AND jsonb_array_length(pending_fields)=1
      RETURNING id, status`,
        [tenantId, inquiryId, salesDraft],
      ),
    )
    expect(update.rows).toStrictEqual([{ id: salesDraft, status: 'DRAFT' }])
    expect(await own(sales)).toBeNull()
    expect(await first()).toBeNull()
    const salesMail = await approve(sales, salesDraft)
    expect(await own(sales)).toStrictEqual({ replyDraftId: salesDraft, status: 'QUEUED', sentAtIso: null })
    expect(await own(owner)).toBeNull()
    const draft = await admin.asTenant({ ...member(sales), readOnly: true }, (tx) =>
      tx.query('SELECT status,sent_by,sent_via FROM reply_draft WHERE tenant_id=$1 AND id=$2', [tenantId, salesDraft]),
    )
    expect(draft.rows).toStrictEqual([{ status: 'SENT', sent_by: sales, sent_via: 'PLATFORM' }])
    expect(await first()).toBeNull()

    // A finalized sales draft did not reach a sender. Its receipt must stay personal.
    expect(await mailEvent(salesMail, 'FAILED')).toBeNull()
    const notHanded = { replyDraftId: salesDraft, status: 'FAILED', sentAtIso: null }
    expect(await own(sales)).toStrictEqual(notHanded)
    expect(await own(owner)).toBeNull()
    expect(await first()).toBeNull()

    const ownerDraft = await saveDraft(owner, 'Which model and mounting type are you using?', false)
    expect(await own(owner)).toBeNull()
    const ownerMail = await approve(owner, ownerDraft)
    expect(await own(owner)).toStrictEqual({ replyDraftId: ownerDraft, status: 'QUEUED', sentAtIso: null })
    expect(await own(sales)).toStrictEqual(notHanded)
    expect(await first()).toBeNull()

    // The second failure is *after* handoff, so the original exact DB time survives.
    const at = await mailEvent(ownerMail, 'SENT')
    if (!at) throw new Error('Expected handoff time from the database')
    const handed = { replyDraftId: ownerDraft, status: 'SENT', sentAtIso: new Date(at).toISOString() }
    expect(await own(owner)).toStrictEqual(handed)
    expect(await first()).toBe(at)
    expect(await mailEvent(ownerMail, 'FAILED')).toBe(at)
    expect(await own(owner)).toStrictEqual({ ...handed, status: 'FAILED' })
    expect(await own(sales)).toStrictEqual(notHanded)
    expect(await first()).toBe(at)
    expect(await inbox(sales)).toStrictEqual([assigned])
    expect(await inbox(owner)).toStrictEqual([assigned])
  } finally {
    await fixture.close()
  }
}, 120_000)
