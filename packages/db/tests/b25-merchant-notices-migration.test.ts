// 1417 on a database that already holds data: the earlier withdrawn notice leaves the inboxes, open buyer requests get their
// deadline and are announced, and a suspended workspace is not mailed about old requests.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations, migrateUp } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const id = (n: number) => `17170000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, C, OWNER_A, OWNER_B, OWNER_C] = [1, 2, 3, 11, 12, 13].map(id) as [string, string, string, string, string, string]

describe('1417 applied over existing rows', () => {
  let tdb: TestDb
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    const all = loadMigrations()
    tdb = await createTestDb({ engine: 'pglite', files: all.filter((f) => f.name < '1417') })
    for (const [tenant, owner, slug, status] of [
      [A, OWNER_A, 'm17-a', 'ACTIVE'],
      [B, OWNER_B, 'm17-b', 'ACTIVE'],
      [C, OWNER_C, 'm17-c', 'SUSPENDED'],
    ]) {
      await rows(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', $3)`,
        [tenant, slug, status],
      )
      await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)`, [owner, `${slug}@t.test`])
      await rows("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, owner])
    }
    // five open requests for A, one closed for A, one open for the suspended C
    for (const [n, tenant, status] of [
      [101, A, 'RECEIVED'],
      [102, A, 'RECEIVED'],
      [103, A, 'RECEIVED'],
      [104, A, 'RECEIVED'],
      [105, A, 'FORWARDED'],
      [106, A, 'REJECTED'],
      [107, C, 'RECEIVED'],
    ] as const) {
      await rows(
        `INSERT INTO data_subject_request (id, tenant_id, request_type, subject_kind, requester_email, idempotency_key, received_at)
         VALUES ($1, $2, 'ACCESS', 'BUYER', $3, $4, now() - interval '60 days')`,
        [id(n), tenant, `x${n}@y.test`, `old-request-key-${n}000`],
      )
      if (status === 'FORWARDED')
        await rows(`UPDATE data_subject_request SET status = 'FORWARDED', due_at = received_at + interval '30 days' WHERE id = $1`, [id(n)])
      if (status === 'REJECTED') {
        await rows(`UPDATE data_subject_request SET status = 'REJECTED', due_at = now(), outcome_note = 'no', handled_by = $2 WHERE id = $1`, [id(n), OWNER_A])
      }
    }
    for (const [n, tenant, owner] of [
      [201, A, OWNER_A],
      [202, B, OWNER_B],
    ] as const) {
      await rows(`INSERT INTO announcement (id, title, body, audience, status, created_by) VALUES ($1, '{"en":"Outage"}', '{"en":"x"}', 'ALL', 'DRAFT', $2)`, [
        id(n),
        OWNER_A,
      ])
      await rows(`UPDATE announcement SET status = 'PUBLISHED', published_by = $2, published_at = now() WHERE id = $1`, [id(n), OWNER_A])
      await rows(
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
         VALUES ($1, $2, 'announcement.published', '{}', 'DELIVERED', $3, 'announcement.published')`,
        [tenant, owner, `announcement:${id(n)}`],
      )
    }
    await rows(`UPDATE announcement SET status = 'WITHDRAWN', withdrawn_at = now() WHERE id = $1`, [id(201)])
    await migrateUp(tdb.admin, { files: all })
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('takes the withdrawn notice out of the inbox and leaves the published one', async () => {
    expect(await rows(`SELECT dedupe_key FROM notification WHERE event_type = 'announcement.published'`)).toEqual([{ dedupe_key: `announcement:${id(202)}` }])
  })

  it('gives every open request its 30 days', async () => {
    const found = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM data_subject_request
        WHERE status NOT IN ('COMPLETED', 'REJECTED') AND due_at IS DISTINCT FROM received_at + interval '30 days'`,
    )
    expect(found[0]?.n).toBe(0)
  })

  it('announces the open ones with one mail per merchant and leaves the suspended workspace alone', async () => {
    const found = await rows(
      `SELECT n.tenant_id, count(DISTINCT n.id)::int AS bells, count(d.id)::int AS mails
         FROM notification n LEFT JOIN notification_delivery d ON d.notification_id = n.id AND d.channel = 'EMAIL'
        WHERE n.event_type = 'privacy.request_received' GROUP BY n.tenant_id`,
    )
    expect(found).toEqual([{ tenant_id: A, bells: 5, mails: 1 }])
  })
})
