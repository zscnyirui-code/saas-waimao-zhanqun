// G4-04: configuration only. Lose a result after the real transaction resolves;
// never manufacture a successful write, a recipient row or an audit entry.
import { randomUUID } from 'node:crypto'
import { CommitOutcomeUnknownError, type Queryable } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { DELETE } from '@/app/api/reports/weekly/recipients/[userId]/route'
import { GET, POST } from '@/app/api/reports/weekly/recipients/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = `${origin}/api/reports/weekly/recipients`
const list = () => GET(new Request(endpoint))
const add = (userId: string) =>
  POST(new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }))
const remove = (userId: string) =>
  DELETE(new Request(`${endpoint}/${userId}`, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ userId }) })

async function check(response: Response, status: number, expected?: unknown) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  if (status === 204) expect(await response.text()).toBe('')
  else expect(await response.json()).toEqual(expected)
}

it('recovers weekly recipient settings after lost add and remove acknowledgements without duplicate audits or deliveries', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No outbound requests in this fixture'))
  try {
    const a = { tenantId: randomUUID(), userId: randomUUID() }
    const b = { tenantId: randomUUID(), userId: randomUUID() }
    const member = randomUUID()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const id of [a.userId, b.userId, member]) {
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [id, `${id}@example.test`])
      }
      for (const { tenantId, userId } of [a, b]) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Merchant','商户','MY','lighting','1.0','ACTIVE')",
          [tenantId, `weekly-${tenantId.slice(0, 12)}`],
        )
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'VIEWER')", [tenantId, userId, member])
      }
    })

    const admin = createDb(t.appDriver, { entry: 'admin' })
    getDb.mockResolvedValue(admin)
    const disconnect = t.breakConnections
    if (!disconnect) throw new Error('Expected the local in-memory pg bridge')
    let lostReplies = 0
    const loseNextReply = () => {
      const driver = {
        ...t.appDriver,
        transaction: async <T>(fn: (q: Queryable) => Promise<T>): Promise<T> => {
          await t.appDriver.transaction(fn)
          lostReplies++
          await disconnect()
          throw new CommitOutcomeUnknownError(new Error('Simulated missing commit acknowledgement'))
        },
      }
      getDb.mockResolvedValueOnce(createDb(driver, { entry: 'admin' }))
    }

    const snapshot = (session: typeof a) =>
      admin.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const recipients = await tx.query<{ id: string; user_id: string; added_by: string }>('SELECT id,user_id,added_by FROM weekly_report_recipient')
        const audit = await tx.query("SELECT action,actor_id,target_id FROM audit_log WHERE target_type='weekly_report_recipient' ORDER BY action")
        return { recipients: recipients.rows, audit: audit.rows }
      })
    const unavailable = { code: 'external_unavailable' }
    const subscribed = { items: [{ userId: member }], nextCursor: null }
    const empty = { items: [], nextCursor: null }

    // The same member subscribes independently at a second merchant.
    currentSession.mockResolvedValue(b)
    await check(await add(member), 200, { changed: true })
    const control = await snapshot(b)
    await check(await list(), 200, subscribed)
    currentSession.mockResolvedValue(a)
    await check(await list(), 200, empty)

    loseNextReply()
    await check(await add(member), 503, unavailable)
    expect(lostReplies).toBe(1)
    getDb.mockRejectedValueOnce(new Error('Local read connection still unavailable'))
    await check(await list(), 503, unavailable)
    await check(await list(), 200, subscribed)
    const saved = await snapshot(a)
    const targetId = saved.recipients[0]?.id
    expect(targetId).toBeTruthy()
    expect(saved.recipients).toEqual([{ id: targetId, user_id: member, added_by: a.userId }])
    const added = { action: 'weekly_report_recipient.add', actor_id: a.userId, target_id: targetId }
    expect(saved.audit).toEqual([added])
    await check(await add(member), 200, { changed: false })
    expect(await snapshot(a)).toEqual(saved)

    loseNextReply()
    await check(await remove(member), 503, unavailable)
    expect(lostReplies).toBe(2)
    await check(await list(), 200, empty)
    const removed = await snapshot(a)
    expect(removed).toEqual({ recipients: [], audit: [added, { ...added, action: 'weekly_report_recipient.remove' }] })
    await check(await remove(member), 204)
    expect(await snapshot(a)).toEqual(removed)
    currentSession.mockResolvedValue(b)
    await check(await list(), 200, subscribed)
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
