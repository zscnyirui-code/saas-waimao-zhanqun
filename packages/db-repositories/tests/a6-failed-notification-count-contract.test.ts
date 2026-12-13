import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `a6faca00-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenantA = id(1)
const tenantB = id(2)
const alice = id(11)
const colleague = id(12)
const note = (n: number) => id(100 + n)
const delivery = (n: number) => id(200 + n)
let db: TestDb

const tenant = (tenantId: string) => ({ tenantId, actor: 'SYSTEM' as const })
const member = (tenantId: string, userId: string) => ({ tenantId, userId, actor: 'MEMBER' as const })

async function newNote(tenantId: string, userId: string, n: number, key: string, inApp = false) {
  await db.db.asTenant(tenant(tenantId), (tx) => tx.query(
    `INSERT INTO notification (id, tenant_id, user_id, template_key, payload, dedupe_key, status)
     VALUES ($1, $2, $3, 'inquiry.received', '{"example":"synthetic"}', $4, $5)`,
    [note(n), tenantId, userId, key, inApp ? 'DELIVERED' : 'QUEUED'],
  ))
}

async function addDelivery(tenantId: string, n: number, channel: 'WEB_PUSH' | 'EMAIL' | 'TELEGRAM', destination: number, fallback?: number) {
  await db.db.asTenant(tenant(tenantId), (tx) => tx.query(
    `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, status, skip_reason, fallback_of_id, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [delivery(n), tenantId, note(destination), channel,
      channel === 'WEB_PUSH' ? 'SKIPPED' : 'QUEUED', channel === 'WEB_PUSH' ? 'NO_BINDING' : null,
      fallback === undefined ? null : delivery(fallback), `contract:${n}`],
  ))
}

async function reportDelivery(tenantId: string, n: number, status: 'FAILED' | 'SENT' | 'DELIVERED') {
  const update = await db.db.asTenant(tenant(tenantId), (tx) => tx.query(
    `UPDATE notification_delivery SET status = $2, error_code = $3 WHERE id = $1 RETURNING id`,
    [delivery(n), status, status === 'FAILED' ? 'SYNTHETIC_FAILURE' : null],
  ))
  expect(update.rows).toEqual([{ id: delivery(n) }])
}

// A6-06's counting contract is the persisted parent row, not a channel row
// or the event's dedupe key. This independently fixes the data shape before
// #303 implements its reader; it does not verify that reader or an ops alert.
async function count(tenantId: string) {
  return db.db.asTenant({ ...tenant(tenantId), readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ failedNotifications: string }>(
      `SELECT count(*)::text AS "failedNotifications" FROM notification WHERE status = 'FAILED'`,
    )
    return rows[0]
  })
}

describe('A6-06 failed notification count contract on the current schema', () => {
  beforeAll(async () => {
    db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    await db.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantA}', 'a6-count-alpha', 'Synthetic Alpha', '示例甲', 'VN', 'lighting', '1.0'),
             ('${tenantB}', 'a6-count-beta', 'Synthetic Beta', '示例乙', 'VN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${alice}', 'a6-alice@example.invalid', 'Synthetic Alice'),
             ('${colleague}', 'a6-peer@example.invalid', 'Synthetic Peer');
      INSERT INTO membership (tenant_id, user_id, role)
      VALUES ('${tenantA}', '${alice}', 'OWNER'), ('${tenantA}', '${colleague}', 'SALES'),
             ('${tenantB}', '${alice}', 'OWNER');
      RESET ROLE;`)
  }, 120_000)

  afterAll(async () => { if (db) await db.close() }, 30_000)

  it('counts only distinct failed parent notifications through real fallback, failures, delivery, and tenant isolation', async () => {
    await newNote(tenantA, alice, 1, 'same-event')
    await newNote(tenantA, colleague, 2, 'same-event')
    await newNote(tenantB, alice, 3, 'same-event')
    await newNote(tenantA, alice, 4, 'in-app-only', true)
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '0' })
    expect(await count(tenantB)).toStrictEqual({ failedNotifications: '0' })

    await addDelivery(tenantA, 1, 'WEB_PUSH', 1)
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '1' })
    await addDelivery(tenantA, 2, 'EMAIL', 1, 1)
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '0' })
    await reportDelivery(tenantA, 2, 'SENT')
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '0' })
    await addDelivery(tenantA, 3, 'TELEGRAM', 1)
    await reportDelivery(tenantA, 2, 'FAILED')
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '0' })
    await reportDelivery(tenantA, 3, 'FAILED')
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '1' })

    await addDelivery(tenantA, 4, 'EMAIL', 2)
    await reportDelivery(tenantA, 4, 'FAILED')
    await addDelivery(tenantB, 5, 'EMAIL', 3)
    await reportDelivery(tenantB, 5, 'FAILED')
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '2' })
    expect(await count(tenantB)).toStrictEqual({ failedNotifications: '1' })

    const marked = await db.db.asTenant(member(tenantA, alice), (tx) => tx.query(
      'UPDATE notification SET read_at = now() WHERE id = $1 RETURNING id', [note(1)],
    ))
    expect(marked.rows).toEqual([{ id: note(1) }])
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '2' })
    await addDelivery(tenantA, 6, 'TELEGRAM', 2)
    await reportDelivery(tenantA, 6, 'DELIVERED')
    expect(await count(tenantA)).toStrictEqual({ failedNotifications: '1' })
    expect(await count(tenantB)).toStrictEqual({ failedNotifications: '1' })
  }, 30_000)

  it('uses a read-only system transaction and rejects SQL writes', async () => {
    await db.db.asTenant({ ...tenant(tenantA), readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ readOnly: string }>(`SELECT current_setting('transaction_read_only') AS "readOnly"`)
      expect(rows).toStrictEqual([{ readOnly: 'on' }])
    })
    await expect(db.db.asTenant({ ...tenant(tenantA), readOnly: true }, (tx) =>
      tx.query('UPDATE notification SET read_at = now() WHERE id = $1', [note(1)]),
    )).rejects.toMatchObject({ code: '25006' })
  })
})
