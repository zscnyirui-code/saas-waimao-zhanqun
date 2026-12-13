// D2-01/02/04. Only membership and routing policy are fixtures. Inquiries enter and are assigned
// through the worker repositories; the two sales desks read the committed results via the admin entry.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { listMemberInquiryTimelineInDb } from '@platform/db-repositories/inquiry-member-timeline'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '../src/index.ts'

const tenantId = randomUUID()
const first = { user: randomUUID(), membership: randomUUID() }
const second = { user: randomUUID(), membership: randomUUID() }
const originalRule = randomUUID()
const priorityRule = randomUUID()
const fallbackRule = randomUUID()

it('keeps the first assignment but routes pending and new inquiries using the updated country rules', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const worker = createEntryDb(fixture.appDriver, 'worker')
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const intake = createPgDatabaseRepositories(worker)
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','region-routing','Sample Lighting','示例灯具','MY','lighting','1.0',true);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${first.user}','first@example.test','First'), ('${second.user}','second@example.test','Second');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        ('${first.membership}','${tenantId}','${first.user}','SALES'), ('${second.membership}','${tenantId}','${second.user}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','RULES');
      INSERT INTO inquiry_assignment_rule(id,tenant_id,position,match_country,membership_id)
        VALUES ('${originalRule}','${tenantId}',10,'SE','${first.membership}');`)

    async function submit(externalRef: string, buyerCountry: string) {
      const { inquiry, deduplicated } = await intake.insertInquiryInDb({
        tenantId,
        channel: 'WEB_FORM',
        externalRef,
        buyerCountry,
        buyerName: 'Sample Buyer',
        buyerEmail: externalRef + '@example.test',
        message: 'Please send a lamp catalogue.',
      })
      expect(deduplicated).toBe(false)
      expect(inquiry).toMatchObject({ tenantId, externalRef, buyerCountry, status: 'NEW' })
      return inquiry.id
    }
    const assign = (id: string) => autoAssignInquiryInDb(worker, tenantId, id)
    const inbox = async (user: string, ids: string[]) => {
      const items = await listMemberInquiryInboxInDb(admin, tenantId, user)
      // No ordering assumption: the two submissions may have the same timestamp.
      expect(items.map((row) => row.id).sort()).toStrictEqual([...ids].sort())
      for (const item of items) expect(item).toMatchObject({ channel: 'WEB_FORM', status: 'NEW' })
    }

    // Read the durable event and audit together: any duplicate of either multiplies the joined rows.
    const persisted = (id: string) =>
      worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<{ event_id: string | null; created_at: Date | null }>(
          `SELECT i.status, i.assignee_id, i.first_replied_at,
                e.id AS event_id, e.created_at, e.actor_type AS event_actor, e.payload,
                a.id AS audit_id, a.actor_type AS audit_actor, a.metadata
           FROM inquiry i
           LEFT JOIN inquiry_event e ON e.tenant_id=i.tenant_id AND e.inquiry_id=i.id AND e.type='ASSIGN'
           LEFT JOIN audit_log a ON a.tenant_id=i.tenant_id AND a.target_id=i.id
                                  AND a.target_type='inquiry' AND a.action='inquiry.auto_assigned'
          WHERE i.tenant_id=$1 AND i.id=$2`,
          [tenantId, id],
        )
        expect(rows).toHaveLength(1)
        const row = rows[0]
        if (!row) throw new Error('Expected a stored inquiry')
        expect(row).toMatchObject({ status: 'NEW', first_replied_at: null })
        return row
      })
    async function assigned(id: string, user: string, ruleId: string) {
      const row = await persisted(id)
      const decision = { from: null, to: user, mode: 'RULES', ruleId }
      expect(row).toMatchObject({
        assignee_id: user,
        event_id: expect.any(String),
        event_actor: 'SYSTEM',
        payload: decision,
        audit_id: expect.any(String),
        audit_actor: 'SYSTEM',
        metadata: decision,
      })
      if (!row.created_at) throw new Error('Expected a committed assignment timestamp')
      expect(await listMemberInquiryTimelineInDb(admin, tenantId, user, id)).toStrictEqual([
        { id: row.event_id, type: 'ASSIGN', createdAtIso: row.created_at.toISOString() },
      ])
      return row
    }

    const existing = await submit('existing', 'SE')
    const pending = await submit('pending', 'NO')
    expect(await assign(existing)).toBe(first.user)
    expect(await assign(pending)).toBeNull()
    const initial = await assigned(existing, first.user, originalRule)
    expect(await persisted(pending)).toMatchObject({ assignee_id: null, event_id: null, audit_id: null })
    await inbox(first.user, [existing])
    await inbox(second.user, [])

    // Keep the original SE rule enabled. A higher priority SE desk and a general fallback now cover new decisions.
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO inquiry_assignment_rule(id,tenant_id,position,match_country,membership_id) VALUES
        ('${priorityRule}','${tenantId}',5,'SE','${second.membership}'),
        ('${fallbackRule}','${tenantId}',20,NULL,'${first.membership}');`)
    const incoming = await submit('incoming', 'SE')
    expect(await assign(existing)).toBeNull()
    expect(await assign(pending)).toBe(first.user)
    expect(await assign(incoming)).toBe(second.user)
    const rerouted = await assigned(pending, first.user, fallbackRule)
    const fresh = await assigned(incoming, second.user, priorityRule)
    for (const id of [existing, pending, incoming]) expect(await assign(id)).toBeNull()
    expect(await assigned(existing, first.user, originalRule)).toStrictEqual(initial)
    expect(await assigned(pending, first.user, fallbackRule)).toStrictEqual(rerouted)
    expect(await assigned(incoming, second.user, priorityRule)).toStrictEqual(fresh)
    await inbox(first.user, [existing, pending])
    await inbox(second.user, [incoming])
    await worker.asTenant({ tenantId, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      const result = await tx.query(
        `SELECT
        (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
        (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries,
        (SELECT count(*)::int FROM outbound_message WHERE tenant_id=$1) AS outbound`,
        [tenantId],
      )
      expect(result.rows).toStrictEqual([{ notices: 0, deliveries: 0, outbound: 0 }])
    })
  } finally {
    await fixture.close()
  }
}, 120_000)
