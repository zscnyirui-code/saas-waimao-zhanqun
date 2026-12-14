// D2-01/02/04. A sales rep reading page 2 must not miss a lead when new assignments arrive.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { autoAssignInquiryInDb, createPgDatabaseRepositories } from '@platform/db-repositories'
import { listAssignedMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-assigned-inbox'
import { getOwnInquiryMessageInDb } from '@platform/db-repositories/own-inquiry-message'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('continues both saved queues through a retry and fresh assignments, then refreshes the country filters', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const alice = { user: randomUUID(), membership: randomUUID(), country: 'VN' }
    const bob = { user: randomUUID(), membership: randomUUID(), country: 'MY' }
    type Desk = typeof alice
    // Only the sales team and its round-robin policy are fixtures.
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ('${tenantId}','inbox-arrival','Lighting Co','合成灯具','VN','lighting','1.0','ACTIVE',true);
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${alice.user}','alice@example.test','Alice'), ('${bob.user}','bob@example.test','Bob');
      INSERT INTO membership(id,tenant_id,user_id,role) VALUES
        ('${alice.membership}','${tenantId}','${alice.user}','SALES'), ('${bob.membership}','${tenantId}','${bob.user}','SALES');
      INSERT INTO inquiry_setting(tenant_id,assignment_mode) VALUES ('${tenantId}','ROUND_ROBIN');
      INSERT INTO inquiry_assignment_rule(tenant_id,position,membership_id) VALUES
        ('${tenantId}',1,'${alice.membership}'), ('${tenantId}',2,'${bob.membership}');`)

    const worker = createEntryDb(fixture.appDriver, 'worker')
    const intake = createPgDatabaseRepositories(worker)
    const member = () => createEntryDb(fixture.appDriver, 'admin')
    const request = (buyerCountry: string, serial: number) => ({
      tenantId,
      channel: 'WEB_FORM' as const,
      externalRef: 'web-' + serial,
      buyerCountry,
      buyerName: 'Buyer ' + serial,
      buyerEmail: `buyer-${serial}@example.test`,
      message: `Please quote model L-${serial} for delivery to ${buyerCountry}.`,
    })
    const accepted = new Map<string, { input: ReturnType<typeof request>; owner: string }>()
    async function arrive(desk: Desk, country = desk.country) {
      const input = request(country, accepted.size + 1)
      const { inquiry, deduplicated } = await intake.insertInquiryInDb(input)
      expect(deduplicated).toBe(false)
      expect(await autoAssignInquiryInDb(worker, tenantId, inquiry.id)).toBe(desk.user)
      accepted.set(inquiry.id, { input, owner: desk.user })
      return inquiry.id
    }
    const page = (desk: Desk, after?: string | null, buyerCountry = desk.country) =>
      listAssignedMemberInquiryInboxInDb(member(), tenantId, desk.user, { status: 'NEW', buyerCountry, after })

    for (let i = 0; i < 21; i++) {
      await arrive(alice)
      await arrive(bob)
    }
    async function open(desk: Desk) {
      const first = await page(desk)
      expect(first.items).toHaveLength(20)
      if (!first.nextCursor) throw Error('Expected a second page')
      const shown = first.items.map((row) => row.id)
      const original = [...accepted].filter(([, record]) => record.owner === desk.user).map(([id]) => id)
      expect(original).toHaveLength(21)
      const tail = original.filter((id) => !shown.includes(id))
      expect(tail).toHaveLength(1)
      expect([...shown, ...tail].sort()).toStrictEqual(original.sort())
      return { desk, shown, after: first.nextCursor, tail }
    }

    const a = await open(alice)
    const b = await open(bob)
    // Replay the exact boundary submission once. It must not consume Alice's next turn.
    const boundary = a.shown.at(-1)
    const old = boundary && accepted.get(boundary)
    if (!old || !boundary) throw Error('Missing boundary inquiry')
    expect(await intake.insertInquiryInDb(old.input)).toMatchObject({ deduplicated: true, inquiry: { id: boundary } })
    expect(await autoAssignInquiryInDb(worker, tenantId, boundary)).toBeNull()

    // Each desk gets one matching inquiry and one for the other country, in opposite orders.
    const freshA = await arrive(alice)
    const otherB = await arrive(bob, alice.country)
    const otherA = await arrive(alice, bob.country)
    const freshB = await arrive(bob)
    async function check(saved: Awaited<ReturnType<typeof open>>, fresh: string, other: string, alternateCountry: string) {
      const { desk, shown, after, tail } = saved
      const last = await page(desk, after)
      expect(last.items.map((row) => row.id)).toStrictEqual(tail)
      expect(last.nextCursor).toBeNull()

      const refreshed = await page(desk)
      expect(refreshed.items.map((row) => row.id)).toStrictEqual([fresh, ...shown.slice(0, 19)])
      if (!refreshed.nextCursor) throw Error('Missing refreshed cursor')
      const more = await page(desk, refreshed.nextCursor)
      expect(more.items.map((row) => row.id)).toStrictEqual([...shown.slice(19), ...tail])
      expect(more.nextCursor).toBeNull()
      const separate = await page(desk, null, alternateCountry)
      expect(separate.items.map((row) => row.id)).toStrictEqual([other])
      expect(separate.nextCursor).toBeNull()
      for (const row of [...refreshed.items, ...more.items, ...separate.items]) {
        const record = accepted.get(row.id)
        if (!record) throw Error('Unexpected inquiry')
        expect(record.owner).toBe(desk.user)
        expect(row).toMatchObject({ status: 'NEW', channel: 'WEB_FORM' })
        expect(await getOwnInquiryMessageInDb(member(), tenantId, desk.user, row.id)).toStrictEqual({ id: row.id, message: record.input.message })
      }
    }
    await check(a, freshA, otherA, bob.country)
    await check(b, freshB, otherB, alice.country)

    // Audit and event counts are independent durable evidence, not a count of returned receipts.
    const rows = await worker.asTenant(
      { tenantId, actor: 'SYSTEM', readOnly: true },
      async (tx) =>
        (
          await tx.query(
            `SELECT i.id, i.assignee_id AS owner,
          (SELECT count(*)::int FROM inquiry_event e WHERE e.tenant_id=i.tenant_id AND e.inquiry_id=i.id AND e.type='ASSIGN') AS assignments,
          (SELECT count(*)::int FROM audit_log a WHERE a.tenant_id=i.tenant_id AND a.target_id=i.id AND a.action='inquiry.auto_assigned') AS audits
          FROM inquiry i WHERE i.tenant_id=$1 ORDER BY i.id`,
            [tenantId],
          )
        ).rows,
    )
    expect(accepted.size).toBe(46)
    expect(rows).toStrictEqual([...accepted.keys()].sort().map((id) => ({ id, owner: accepted.get(id)?.owner, assignments: 1, audits: 1 })))
  } finally {
    await fixture.close()
  }
}, 120_000)
