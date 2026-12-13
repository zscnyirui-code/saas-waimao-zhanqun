// G4-04 / A2-04,05: use real recipient routes and a local membership fixture.
// No invite handler, session revocation or weekly delivery service is under test.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/api/reports/weekly/recipients/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = `${origin}/api/reports/weekly/recipients`
type Owner = { tenantId: string; userId: string }
type Recipient = { id: string; user_id: string; added_by: string }

async function register(owner: Owner, userId: string) {
  currentSession.mockResolvedValueOnce(owner)
  const response = await POST(
    new Request(endpoint, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    }),
  )
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ changed: true })
}

async function checkList(owner: Owner, users: string[]) {
  currentSession.mockResolvedValueOnce(owner)
  const response = await GET(new Request(endpoint))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ items: users.toSorted().map((userId) => ({ userId })), nextCursor: null })
}

function recipient(rows: Recipient[], userId: string, owner: Owner) {
  const found = rows.filter((row) => row.user_id === userId)
  expect(found).toEqual([{ id: expect.any(String), user_id: userId, added_by: owner.userId }])
  const [row] = found
  if (!row) throw new Error('Missing explicit weekly registration')
  return row
}

it('requires a fresh weekly registration after the same account rejoins one of two merchants', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline membership fixture'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    const member = randomUUID()
    const colleague = randomUUID()
    const oldMembership = randomUUID()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const userId of [a.userId, b.userId, member, colleague]) {
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [userId, `${userId}@example.test`])
      }
      for (const { tenantId, userId } of [a, b]) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Merchant','商户','MY','lighting','1.0','ACTIVE')",
          [tenantId, `weekly-${tenantId.slice(0, 12)}`],
        )
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      }
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES ($1,$2,$3,'VIEWER')", [oldMembership, a.tenantId, member])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'VIEWER'),($3,$4,'VIEWER')", [b.tenantId, member, a.tenantId, colleague])
    })

    const admin = createDb(t.appDriver, { entry: 'admin' })
    getDb.mockResolvedValue(admin)
    const snapshot = (owner: Owner) =>
      admin.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const records = await tx.query<Recipient>('SELECT id,user_id,added_by FROM weekly_report_recipient ORDER BY user_id')
        const audits = await tx.query("SELECT id,actor_id,action,target_id FROM audit_log WHERE target_type='weekly_report_recipient' ORDER BY id")
        return { records: records.rows, audits: audits.rows }
      })
    const addition = (owner: Owner, row: Recipient) => ({
      id: expect.any(String),
      actor_id: owner.userId,
      action: 'weekly_report_recipient.add',
      target_id: row.id,
    })

    await register(a, member)
    await register(a, colleague)
    await register(b, member)
    await checkList(a, [member, colleague])
    await checkList(b, [member])
    const before = await snapshot(a)
    const control = await snapshot(b)
    const old = recipient(before.records, member, a)
    const peer = recipient(before.records, colleague, a)
    expect(before.audits).toHaveLength(2)
    expect(before.audits).toEqual(expect.arrayContaining([addition(a, old), addition(a, peer)]))
    expect(control.audits).toEqual([addition(b, recipient(control.records, member, b))])

    // Remove only the membership. The 0820 foreign key must delete the row,
    // not merely hide it while the GET's membership join cannot find it.
    const context = { ...a, actor: 'MEMBER' } as const
    const deleted = await admin.asTenant(context, (tx) =>
      tx.query('DELETE FROM membership WHERE tenant_id=$1 AND user_id=$2 AND id=$3 RETURNING id', [a.tenantId, member, oldMembership]),
    )
    expect(deleted.rows).toEqual([{ id: oldMembership }])
    await checkList(a, [colleague])
    const remaining = { records: [peer], audits: before.audits }
    expect(await snapshot(a)).toEqual(remaining)
    expect(await snapshot(b)).toEqual(control)

    const rejoined = await admin.asTenant(context, (tx) =>
      tx.query<{ id: string }>("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'VIEWER') RETURNING id", [a.tenantId, member]),
    )
    expect(rejoined.rows).toEqual([{ id: expect.any(String) }])
    expect(rejoined.rows[0]?.id).not.toBe(oldMembership)
    await checkList(a, [colleague])
    expect(await snapshot(a)).toEqual(remaining)

    await register(a, member)
    await checkList(a, [member, colleague])
    const after = await snapshot(a)
    const fresh = recipient(after.records, member, a)
    expect(fresh.id).not.toBe(old.id)
    expect(after.records).toHaveLength(2)
    expect(after.records).toContainEqual(peer)
    expect(after.audits).toHaveLength(3)
    expect(after.audits).toEqual(expect.arrayContaining([...before.audits, addition(a, fresh)]))
    await checkList(b, [member])
    expect(await snapshot(b)).toEqual(control)

    const effects = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query(`SELECT (SELECT count(*)::int FROM weekly_report) AS reports, (SELECT count(*)::int FROM workflow_run) AS jobs,
        (SELECT count(*)::int FROM notification) AS notices, (SELECT count(*)::int FROM notification_delivery) AS deliveries`)
    })
    expect(effects.rows).toEqual([{ reports: 0, jobs: 0, notices: 0, deliveries: 0 }])
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
