// D2-04: exercise the public backend entry point against the actual assignment tables and RLS.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { autoAssignInquiryInDb } from '../src/index.ts'

describe('D2-04 | persisted inquiry assignment', () => {
  let t: TestDb
  beforeAll(async () => {
    // The other repository tests intentionally use 0001–0006; D2 needs its real 0510 schema.
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0510' }) })
  }, 120_000)
  afterAll(async () => {
    if (t) await t.close()
  })

  const seed = (sql: string) => t.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
  const q = (id: string | null) => (id ? `'${id}'` : 'NULL')
  async function tenant() {
    const id = randomUUID()
    await seed(`INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${id}', '${id}', 'Synthetic example', '测试', 'VN', 'lighting', '1.0')`)
    return id
  }
  async function member(tenantId: string, role: 'SALES' | 'VIEWER' = 'SALES', suspended = false) {
    const userId = randomUUID(),
      membershipId = randomUUID()
    await seed(`
      INSERT INTO user_account(id, email, display_name) VALUES ('${userId}', '${userId}@example.test', 'Synthetic');
      INSERT INTO membership(id, tenant_id, user_id, role, status, suspended_at)
      VALUES ('${membershipId}', '${tenantId}', '${userId}', '${role}', '${suspended ? 'SUSPENDED' : 'ACTIVE'}', ${suspended ? 'now()' : 'NULL'})`)
    return { userId, membershipId }
  }
  async function inquiry(tenantId: string, country = 'VN', status = 'NEW', test = false, assignee: string | null = null) {
    const id = randomUUID()
    await seed(`INSERT INTO inquiry(id, tenant_id, channel, message, buyer_country, status, is_test, assignee_id)
      VALUES ('${id}', '${tenantId}', 'MANUAL', 'Synthetic inquiry', '${country}', '${status}', ${test}, ${q(assignee)})`)
    return id
  }
  async function rule(
    tenantId: string,
    m: { membershipId: string },
    pos: number,
    country: string | null = null,
    category: string | null = null,
    enabled = true,
  ) {
    const id = randomUUID()
    await seed(`INSERT INTO inquiry_assignment_rule(id, tenant_id, position, membership_id, enabled, match_country, match_category_id)
      VALUES ('${id}', '${tenantId}', ${pos}, '${m.membershipId}', ${enabled}, ${q(country)}, ${q(category)})`)
    return id
  }
  async function snapshot(tenantId: string, id: string) {
    return t.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ assignee_id: string | null; events: number }>(
        `
        SELECT i.assignee_id, (SELECT count(*)::int FROM inquiry_event e WHERE e.inquiry_id=i.id AND e.type='ASSIGN') AS events
        FROM inquiry i WHERE i.id=$1`,
        [id],
      )
      return res.rows[0]
    })
  }

  it('default MANUAL leaves a new inquiry unassigned without emitting an event', async () => {
    const a = await tenant(),
      recipient = await member(a),
      id = await inquiry(a)
    await rule(a, recipient, 1)
    expect(await autoAssignInquiryInDb(t.db, a, id)).toBeNull()
    expect(await snapshot(a, id)).toEqual({ assignee_id: null, events: 0 })
  })
  it('RULES combines country and product categories across all recorded items, skips ineligible members, and takes the first match', async () => {
    const a = await tenant(),
      ca = randomUUID(),
      cb = randomUUID(),
      p = randomUUID()
    const chosen = await member(a),
      fallback = await member(a),
      viewer = await member(a, 'VIEWER'),
      suspended = await member(a, 'SALES', true)
    await seed(`
      INSERT INTO inquiry_setting(tenant_id, assignment_mode) VALUES ('${a}', 'RULES');
      INSERT INTO product_category(id, tenant_id, name_zh, slug) VALUES ('${ca}', '${a}', '一', 'a'), ('${cb}', '${a}', '二', 'b');
      INSERT INTO product (id, tenant_id, category_id, name_zh, slug) VALUES ('${p}', '${a}', '${ca}', '产品', 'product')`)
    await rule(a, fallback, 0, 'MY', ca)
    await rule(a, fallback, 1, 'VN', cb)
    await rule(a, viewer, 2, 'VN', ca)
    await rule(a, suspended, 3, 'VN', ca)
    await rule(a, fallback, 4, 'VN', ca, false)
    await rule(a, chosen, 5, 'VN', ca)
    await rule(a, fallback, 6)
    const id = await inquiry(a),
      unclassified = await inquiry(a)
    await seed(`INSERT INTO inquiry_item(tenant_id,inquiry_id,product_name,product_id,position) VALUES
      ('${a}','${id}','Unknown',NULL,0), ('${a}','${id}','Classified','${p}',1)`)
    expect(await autoAssignInquiryInDb(t.db, a, id)).toBe(chosen.userId)
    expect(await autoAssignInquiryInDb(t.db, a, id)).toBeNull()
    expect(await snapshot(a, id)).toEqual({ assignee_id: chosen.userId, events: 1 })
    expect(await autoAssignInquiryInDb(t.db, a, unclassified)).toBe(fallback.userId)
  })
  it('ROUND_ROBIN rotates eligible unconditional rules and preserves assignments, even on repeated calls', async () => {
    const a = await tenant(),
      first = await member(a),
      second = await member(a),
      conditional = await member(a)
    await seed(`INSERT INTO inquiry_setting(tenant_id, assignment_mode) VALUES ('${a}', 'ROUND_ROBIN')`)
    await rule(a, conditional, 0, 'VN')
    await rule(a, second, 2)
    await rule(a, first, 1)
    for (const pick of [first, second, first]) {
      const id = await inquiry(a)
      expect(await autoAssignInquiryInDb(t.db, a, id)).toBe(pick.userId)
      expect(await autoAssignInquiryInDb(t.db, a, id)).toBeNull()
      expect(await snapshot(a, id)).toEqual({ assignee_id: pick.userId, events: 1 })
    }
  })
  it('does not assign other tenants, test inquiries, non-NEW states or an already assigned inquiry', async () => {
    const a = await tenant(),
      b = await tenant(),
      target = await member(a),
      original = await member(a),
      bTarget = await member(b)
    await seed(`INSERT INTO inquiry_setting(tenant_id, assignment_mode) VALUES ('${a}', 'RULES'), ('${b}', 'RULES')`)
    await rule(a, target, 1)
    await rule(b, bTarget, 1)
    const foreign = await inquiry(b)
    expect(await autoAssignInquiryInDb(t.db, a, foreign)).toBeNull()
    expect(await snapshot(b, foreign)).toEqual({ assignee_id: null, events: 0 })
    for (const [status, isTest, existing] of [
      ['NEW', true, null],
      ['SPAM', false, null],
      ['IN_PROGRESS', false, null],
      ['NEW', false, original.userId],
    ] as const) {
      const id = await inquiry(a, 'VN', status, isTest, existing)
      expect(await autoAssignInquiryInDb(t.db, a, id)).toBeNull()
      expect(await snapshot(a, id)).toEqual({ assignee_id: existing, events: 0 })
    }
  })
})
