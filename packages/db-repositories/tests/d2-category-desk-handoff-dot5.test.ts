// D2-01/02/04: routing uses the whole committed selection, not the first display page.
// In-process database only. Product and inquiry_item snapshots are fixtures; the
// intake repository creates the headers, not a browser cart or an item-write API.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { listOwnInquiryItemsInDb } from '@platform/db-repositories/own-inquiry-items'
import { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const desk = () => ({ user: randomUUID(), member: randomUUID(), category: randomUUID(), rule: randomUUID() })

it('routes the mixed order by its priority category on page two and delivers the matching line to the assigned desk', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenant = randomUUID()
    const general = desk()
    const specialist = desk()
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const intake = createPgDatabaseRepositories(worker)
    const panels = Array.from({ length: 20 }, (_, i) => ({
      productId: randomUUID(),
      productName: 'Panel ' + (i + 1),
      quantity: (50 + i).toFixed(3),
      unit: 'pcs',
    }))
    const strip = { productId: randomUUID(), productName: 'Custom light strip', quantity: '12.500', unit: 'm' }
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ('${tenant}','fixture-desks','Fixture Lighting','示例灯具','CN','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${general.user}','panels@example.test','Panels'), ('${specialist.user}','strips@example.test','Strips');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        ('${general.member}','${tenant}','${general.user}','SALES'), ('${specialist.member}','${tenant}','${specialist.user}','SALES');
      INSERT INTO product_category(id,tenant_id,name_zh,slug) VALUES
        ('${general.category}','${tenant}','灯板','panel'), ('${specialist.category}','${tenant}','定制灯带','strip');
      INSERT INTO product(id,tenant_id,category_id,name_zh,slug) VALUES
        ${panels.map((p, i) => `('${p.productId}','${tenant}','${general.category}','灯板 ${i + 1}','panel-${i + 1}')`).join(',')},
        ('${strip.productId}','${tenant}','${specialist.category}','定制灯带','custom-strip');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenant}','RULES');
      INSERT INTO inquiry_assignment_rule(id,tenant_id,position,membership_id,match_country,match_category_id) VALUES
        ('${general.rule}','${tenant}',20,'${general.member}','DE','${general.category}'),
        ('${specialist.rule}','${tenant}',10,'${specialist.member}','DE','${specialist.category}');`)

    async function submit(externalRef: string, message: string, products: typeof panels) {
      const { inquiry, deduplicated } = await intake.insertInquiryInDb({
        tenantId: tenant,
        channel: 'WEB_FORM',
        externalRef,
        buyerCountry: 'DE',
        buyerName: 'Fixture buyer',
        buyerEmail: externalRef + '@example.test',
        message,
      })
      expect(deduplicated).toBe(false)
      const items = products.map((p) => ({ id: randomUUID(), ...p }))
      await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
        INSERT INTO inquiry_item(id,tenant_id,inquiry_id,position,product_id,product_name,quantity,unit) VALUES
        ${items.map((p, i) => `('${p.id}','${tenant}','${inquiry.id}',${i},'${p.productId}','${p.productName}',${p.quantity},'${p.unit}')`).join(',')};`)
      return { id: inquiry.id, message, items }
    }
    const regular = await submit('office', 'Please check panel stock.', panels)
    const mixed = await submit('studio', 'Can you supply the panels and a custom length of strip?', [...panels, strip])
    const assign = (id: string) => autoAssignInquiryInDb(worker, tenant, id)
    expect(await assign(mixed.id)).toBe(specialist.user)
    expect(await assign(regular.id)).toBe(general.user)
    expect(await assign(regular.id)).toBeNull()
    expect(await assign(mixed.id)).toBeNull()

    async function openDesk(rep: typeof general, order: typeof regular) {
      const admin = createEntryDb(fixture.appDriver, 'admin')
      const inbox = await listAssignedMemberInquiryInboxInDb(admin, tenant, rep.user, { status: 'NEW', buyerCountry: 'DE' })
      expect(inbox).toStrictEqual({ items: [{ id: order.id, status: 'NEW', channel: 'WEB_FORM', receivedAtIso: expect.any(String) }], nextCursor: null })
      const id = inbox.items[0]?.id
      if (!id) throw new Error('Expected a committed assignment')
      expect(await getOwnInquiryMessageInDb(admin, tenant, rep.user, id)).toStrictEqual({ id, message: order.message })
      const first = await listOwnInquiryItemsInDb(admin, tenant, rep.user, id)
      expect(first?.items).toStrictEqual(order.items.slice(0, 20))
      if (order.items.length === 20) expect(first?.nextCursor).toBeNull()
      else {
        if (!first?.nextCursor) throw new Error('Expected the priority item on page two')
        const last = await listOwnInquiryItemsInDb(admin, tenant, rep.user, id, { after: first.nextCursor })
        expect(last).toStrictEqual({ items: order.items.slice(20), nextCursor: null })
      }
      // One event and audit for the actual winning rule, not just a matching assignee.
      const decision = { from: null, to: rep.user, mode: 'RULES', ruleId: rep.rule }
      await worker.asTenant({ tenantId: tenant, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT i.first_replied_at,e.payload,a.metadata
          FROM inquiry i
          JOIN inquiry_event e ON e.tenant_id=i.tenant_id AND e.inquiry_id=i.id AND e.type='ASSIGN'
          JOIN audit_log a ON a.tenant_id=i.tenant_id AND a.target_id=i.id AND a.action='inquiry.auto_assigned'
          WHERE i.tenant_id=$1 AND i.id=$2`,
          [tenant, id],
        )
        expect(rows).toStrictEqual([{ first_replied_at: null, payload: decision, metadata: decision }])
      })
    }
    await openDesk(general, regular)
    await openDesk(specialist, mixed)
    await worker.asTenant({ tenantId: tenant, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const { rows } = await tx.query(
        `SELECT (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS sends,
        (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
        (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries`,
        [tenant],
      )
      expect(rows).toStrictEqual([{ sends: 0, notices: 0, deliveries: 0 }])
    })
  } finally {
    await fixture.close()
  }
}, 120_000)
