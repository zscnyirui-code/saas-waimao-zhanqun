// D1-06 → D2-04/05 → D3-05/06. Real repository intake, assignment, member reads
// and DB triggers. The two approvals and mail events are fixture rows, not network operations.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { getLatestOwnReplyDeliveryInDb } from '@platform/db-repositories/own-reply-delivery'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('keeps the newer approved reply visible through late delivery of the first and retains only the first handoff as the inquiry response', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const tenantId = randomUUID()
    const userId = randomUUID()
    const membership = randomUUID()
    const member = { tenantId, userId, actor: 'MEMBER' } as const
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','reply-desk','Fixture Lamps','示例灯具','MY','lighting','1.0',true);
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','sales@example.test','Fixture Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES ('${membership}','${tenantId}','${userId}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenantId}',1,'${membership}');`)

    const buyerEmail = 'buyer@example.test'
    const { inquiry, deduplicated } = await createPgDatabaseRepositories(worker).insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef: 'fixture-lamps',
      buyerEmail,
      buyerName: 'Fixture Buyer',
      buyerCountry: 'SE',
      message: 'Do you have a lamp catalogue and a mounting guide?',
    })
    expect(deduplicated).toBe(false)
    expect(await autoAssignInquiryInDb(worker, tenantId, inquiry.id)).toBe(userId)
    const inbox = () => listMemberInquiryInboxInDb(admin, tenantId, userId)
    const rows = await inbox()
    expect(rows).toMatchObject([{ id: inquiry.id, channel: 'WEB_FORM', status: 'NEW' }])
    const [item] = rows
    if (!item) throw new Error('Expected the assigned inquiry in the sales inbox')
    const inquiryId = item.id
    const latest = () => getLatestOwnReplyDeliveryInDb(admin, tenantId, userId, inquiryId)
    const firstResponse = () =>
      worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const result = await tx.query<{ at: string | null }>('SELECT first_replied_at::text AS at FROM inquiry WHERE tenant_id=$1 AND id=$2', [
          tenantId,
          inquiryId,
        ])
        return result.rows[0]?.at
      })

    // Use different transactions so a saved but unapproved draft is independently observable.
    async function draft(body: string) {
      const draftId = randomUUID()
      const messageId = randomUUID()
      await admin.asTenant(member, (tx) =>
        tx.query(
          `INSERT INTO reply_draft(id,tenant_id,inquiry_id,author_type,language,body,created_by)
         VALUES ($1,$2,$3,'USER','en',$4,$5)`,
          [draftId, tenantId, inquiryId, body, userId],
        ),
      )
      const queue = () =>
        admin.asTenant(member, (tx) =>
          tx.query(
            `INSERT INTO outbound_message(id,tenant_id,inquiry_id,reply_draft_id,kind,from_email,to_email,subject,body_text,idempotency_key,approved_by,approved_at)
         VALUES ($1,$2,$3,$4,'REPLY','sales@example.test',$5,'Lighting',$6,$7,$8,now())`,
            [messageId, tenantId, inquiryId, draftId, buyerEmail, body, 'fixture-' + messageId, userId],
          ),
        )
      const advance = (status: 'SENT' | 'DELIVERED') =>
        worker.asSystem({ tenantId, workflowKey: 'mail.delivery', runId: randomUUID() }, async (tx) => {
          // Both sent_at and first_replied_at must come from the migrations, not the fixture.
          const change = status === 'SENT' ? "status='SENT', provider='fixture', provider_message_id=id::text" : "status='DELIVERED'"
          const result = await tx.query<{ at: string | null }>(
            `UPDATE outbound_message SET ${change} WHERE tenant_id=$1 AND inquiry_id=$2 AND id=$3 RETURNING sent_at::text AS at`,
            [tenantId, inquiryId, messageId],
          )
          const at = result.rows[0]?.at
          if (!at) throw new Error('Expected a database handoff timestamp')
          return at
        })
      return { draftId, queue, advance }
    }

    expect(await latest()).toBeNull()
    const one = await draft('Which series would you like in the catalogue?')
    expect(await latest()).toBeNull()
    await one.queue()
    expect(await latest()).toStrictEqual({ replyDraftId: one.draftId, status: 'QUEUED', sentAtIso: null })
    expect(await firstResponse()).toBeNull()
    const firstAt = await one.advance('SENT')
    const firstSent = { replyDraftId: one.draftId, status: 'SENT', sentAtIso: new Date(firstAt).toISOString() }
    expect(await latest()).toStrictEqual(firstSent)
    expect(await firstResponse()).toBe(firstAt)

    const two = await draft('Do you need the ceiling or wall mounting guide?')
    expect(two.draftId).not.toBe(one.draftId)
    expect(await latest()).toStrictEqual(firstSent)
    await two.queue()
    const waiting = { replyDraftId: two.draftId, status: 'QUEUED', sentAtIso: null }
    expect(await latest()).toStrictEqual(waiting)
    expect(await one.advance('DELIVERED')).toBe(firstAt)
    expect(await latest()).toStrictEqual(waiting)
    expect(await firstResponse()).toBe(firstAt)

    const secondAt = await two.advance('SENT')
    const secondSent = { replyDraftId: two.draftId, status: 'SENT', sentAtIso: new Date(secondAt).toISOString() }
    expect(secondSent.sentAtIso).not.toBe(firstSent.sentAtIso)
    expect(await latest()).toStrictEqual(secondSent)
    expect(await firstResponse()).toBe(firstAt)
    expect(await two.advance('DELIVERED')).toBe(secondAt)
    expect(await latest()).toStrictEqual({ ...secondSent, status: 'DELIVERED' })
    expect(await firstResponse()).toBe(firstAt)
    expect((await inbox()).map((row) => row.id)).toStrictEqual([inquiryId])
  } finally {
    await fixture.close()
  }
}, 120_000)
