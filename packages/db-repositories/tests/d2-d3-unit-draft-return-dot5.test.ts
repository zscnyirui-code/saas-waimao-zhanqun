// D2-02/09 × D3-01/06: the seller explicitly checks the stored basket before writing a second draft.
// Only the two inquiry_item snapshots are fixtures beyond shop setup. No storefront import or automatic wording is implied.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { listOwnInquiryItemsInDb } from '@platform/db-repositories/own-inquiry-items'
import { saveOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft'
import { getOwnManualDraftContextInDb } from '@platform/db-repositories/own-manual-draft-context'
import { discardOwnManualDraftInDb } from '@platform/db-repositories/own-manual-draft-discard'
import { getLatestOwnManualDraftInDb, type OwnManualDraft } from '@platform/db-repositories/own-manual-draft-read'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('after discarding the pieces confirmation only that inquiry falls back; the cartons confirmation survives reconnect and late saves', async () => {
  const fixture = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  try {
    const { appDriver, breakConnections } = fixture
    if (!breakConnections) throw new Error('Expected the in-process PGlite bridge')
    const tenant = randomUUID()
    const seller = randomUUID()
    const membership = randomUUID()
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
      VALUES ('${tenant}','unit-desk','Demo Lighting','灯具示例','MY','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES ('${seller}','sales@desk.example.test','Fixture Sales');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES ('${membership}','${tenant}','${seller}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenant}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES ('${tenant}',1,'${membership}');`)

    const worker = createEntryDb(appDriver, 'worker')
    const member = () => createEntryDb(appDriver, 'admin')
    const repo = createPgDatabaseRepositories(worker)
    async function admit(key: string, message: string, unit: 'pcs' | 'cartons') {
      const { inquiry, deduplicated } = await repo.insertInquiryInDb({
        tenantId: tenant,
        channel: 'WEB_FORM',
        externalRef: key,
        buyerEmail: key + '@example.test',
        buyerName: 'Fixture buyer',
        buyerCountry: 'GB',
        message,
      })
      expect(deduplicated).toBe(false)
      const item = { id: randomUUID(), productId: null, productName: 'L-7 lamp', quantity: '24.000', unit }
      await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
        INSERT INTO inquiry_item(id,tenant_id,inquiry_id,product_name,quantity,unit)
        VALUES ('${item.id}','${tenant}','${inquiry.id}','L-7 lamp',24,'${unit}');`)
      expect(await autoAssignInquiryInDb(worker, tenant, inquiry.id)).toBe(seller)
      return { id: inquiry.id, message, item }
    }
    const pieces = await admit('sample-request', 'Please check my sample order.', 'pcs')
    const cartons = await admit('stock-request', 'Please check my stock order.', 'cartons')
    const inbox = () => listAssignedMemberInquiryInboxInDb(member(), tenant, seller)
    const initial = await inbox()
    expect(initial.items.map((row) => row.id).sort()).toEqual([pieces.id, cartons.id].sort())
    for (const row of initial.items) expect(row.status).toBe('NEW')
    type Order = typeof pieces
    async function line(order: Order) {
      const selected = await listOwnInquiryItemsInDb(member(), tenant, seller, order.id)
      expect(selected).toStrictEqual({ items: [order.item], nextCursor: null })
      const row = selected?.items[0]
      if (!row) throw new Error('Missing buyer selection')
      return row
    }
    const common = { language: 'en', subject: 'L-7 lamp', body: 'Thank you. Could you confirm the order details?' }
    async function draft(order: Order, body = common.body) {
      const input = { ...common, body, inquiryId: order.id, idempotencyKey: randomUUID() }
      const save = () => saveOwnManualDraftInDb(member(), tenant, seller, input)
      const receipt = await save()
      expect(receipt.status).toBe('DRAFT')
      return { save, receipt, snapshot: { ...common, body, id: receipt.id } }
    }
    async function confirmUnit(order: Order) {
      const item = await line(order)
      return draft(order, `Please confirm: ${item.productName}, ${item.quantity} ${item.unit}.`)
    }
    const firstA = await draft(pieces)
    const firstB = await draft(cartons)
    const checkedB = await confirmUnit(cartons)
    const checkedA = await confirmUnit(pieces)
    const drafts = [firstA, firstB, checkedB, checkedA]
    expect(new Set(drafts.map((d) => d.receipt.id)).size).toBe(4)
    expect(checkedA.snapshot.body).toBe('Please confirm: L-7 lamp, 24.000 pcs.')
    expect(checkedB.snapshot.body).toBe('Please confirm: L-7 lamp, 24.000 cartons.')

    const context = (order: Order, id: string) => getOwnManualDraftContextInDb(member(), tenant, seller, order.id, id)
    async function resume(order: Order, expected: OwnManualDraft) {
      const last = await getLatestOwnManualDraftInDb(member(), tenant, seller, order.id)
      expect(last).toStrictEqual(expected)
      if (!last) throw new Error('Missing unsent draft')
      expect(await context(order, last.id)).toStrictEqual({ inquiry: { id: order.id, message: order.message }, draft: expected })
      return last
    }
    await breakConnections()
    expect(await firstB.save()).toStrictEqual(firstB.receipt)
    const reviewed = await resume(pieces, checkedA.snapshot)
    await resume(cartons, checkedB.snapshot)
    const discard = () =>
      discardOwnManualDraftInDb(member(), tenant, seller, {
        inquiryId: pieces.id,
        draftId: reviewed.id,
        expectedLanguage: reviewed.language,
        expectedSubject: reviewed.subject,
        expectedBody: reviewed.body,
      })
    const discarded = { id: reviewed.id, status: 'DISCARDED' }
    expect(await discard()).toStrictEqual(discarded)
    await breakConnections()
    expect(await discard()).toStrictEqual(discarded)
    expect(await firstA.save()).toStrictEqual(firstA.receipt)
    expect(await context(pieces, reviewed.id)).toBeNull()
    await resume(pieces, firstA.snapshot)
    await resume(cartons, checkedB.snapshot)
    expect(await context(cartons, firstB.receipt.id)).toStrictEqual({ inquiry: { id: cartons.id, message: cartons.message }, draft: firstB.snapshot })
    await line(pieces)
    await line(cartons)
    expect(await inbox()).toStrictEqual(initial)

    // Independent SQL oracle for the audited action targets and absence of any actual response.
    await createEntryDb(appDriver, 'worker').asTenant({ tenantId: tenant, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const audit = await tx.query(`SELECT target_id,action FROM audit_log WHERE tenant_id=$1 AND actor_id=$2 ORDER BY action,target_id`, [tenant, seller])
      expect(audit.rows).toStrictEqual([
        ...drafts
          .map((d) => d.receipt.id)
          .sort()
          .map((target_id) => ({ target_id, action: 'reply_draft.create' })),
        { target_id: reviewed.id, action: 'reply_draft.discard' },
      ])
      const effects = await tx.query(
        `SELECT count(*)::int AS drafts,count(sent_at)::int AS sent,
        (SELECT count(first_replied_at)::int FROM inquiry WHERE tenant_id=$1) AS replies,
        (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS messages,
        (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events
        FROM reply_draft WHERE tenant_id=$1`,
        [tenant],
      )
      expect(effects.rows).toStrictEqual([{ drafts: 4, sent: 0, replies: 0, messages: 0, events: 0 }])
    })
  } finally {
    await fixture.close()
  }
}, 120_000)
