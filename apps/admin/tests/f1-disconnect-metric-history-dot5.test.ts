// F1-06 × G3-01/05: real disconnect triggers and metric-history handler in
// one offline database. The receipt is a local fixture, not a provider call.
import { readFileSync } from 'node:fs'
import type { Db, Queryable } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { storeSocialPostMetricSnapshot } from '@platform/db-repositories/social-post-metric-snapshot'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const a = { tenantId: 'aaaaaaaa-0000-0000-0000-000000000001', userId: 'aaaaaaaa-1111-0000-0000-000000000001' }
const b = { tenantId: 'bbbbbbbb-0000-0000-0000-000000000002', userId: 'bbbbbbbb-1111-0000-0000-000000000002' }
const account = 'a1200000-0000-0000-0000-000000000001'
const post = (n: number) => `a7000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const published = post(1)
const otherMerchantPost = 'b7000000-0000-0000-0000-000000000001'

async function seed(t: TestDb, admin: Db) {
  // Reuse the frozen synthetic setup only, never the assertion section.
  const sql = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
  const end = sql.indexOf('-- ---------- 1. 闸门结果')
  if (end <= 0) throw new Error('Missing 0730 seed boundary')
  await t.admin.exec(sql.slice(0, end) + '\nRESET ALL;')
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id IN ($1,$2)", [a.tenantId, b.tenantId])
    await tx.query(
      `INSERT INTO social_post (id,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at)
      SELECT $1,tenant_id,content_plan_id,social_account_id,platform,media_type,language,publish_at+interval '8 days'
      FROM social_post WHERE id=$2`,
      [post(9), published],
    )
    for (const [postId, grantId] of [
      [published, 'a6600000-0000-0000-0000-000000000001'],
      [post(3), 'a6600000-0000-0000-0000-000000000001'],
      [post(7), 'a6600000-0000-0000-0000-000000000001'],
      [post(8), 'a6600000-0000-0000-0000-000000000002'],
      [otherMerchantPost, 'b6600000-0000-0000-0000-000000000001'],
    ]) {
      await tx.query(
        `INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
        SELECT tenant_id,id,content_revision,id,g,true,'rules@1' FROM social_post
        CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
        WHERE id=$1`,
        [postId],
      )
      await tx.query("UPDATE social_post SET status='GATE_PASSED',autopilot_grant_id=$2 WHERE id=$1", [postId, grantId])
    }
  })
  for (const [owner, ids] of [
    [a, [published, post(3), post(8)]],
    [b, [otherMerchantPost]],
  ] as const) {
    await admin.asTenant({ ...owner, actor: 'MEMBER' }, async (tx) => {
      for (const id of ids) await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [id])
    })
  }
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('INSERT INTO post_attempt(tenant_id,post_id,attempt_no) VALUES ($1,$2,1)', [a.tenantId, published])
    await tx.query("UPDATE post_attempt SET status='SUCCEEDED',external_post_id='fixture-archive' WHERE post_id=$1", [published])
    const result = await tx.query<{ published_at: Date }>("UPDATE social_post SET status='PUBLISHED' WHERE id=$1 RETURNING published_at", [published])
    const row = result.rows[0]
    if (!row) throw new Error('Missing synthetic receipt')
    return row.published_at.toISOString()
  })
}

async function snapshot(tx: Queryable, tenantId: string) {
  const rows = async (sql: string) => (await tx.query(sql, [tenantId])).rows
  return {
    accounts: await rows('SELECT id,status,disconnected_by,disconnected_at FROM social_account WHERE tenant_id=$1 ORDER BY id'),
    posts: await rows(`SELECT id,social_account_id,status,content_revision,confirmed_by,cancel_reason,cancelled_by,cancelled_at,published_at,external_post_id
      FROM social_post WHERE tenant_id=$1 ORDER BY id`),
    receipts: await rows('SELECT id,post_id,attempt_no,external_post_id,status,finished_at FROM post_attempt WHERE tenant_id=$1 ORDER BY id'),
    audit: await rows(`SELECT id,actor_type,target_id,metadata->>'day' AS day FROM audit_log
      WHERE tenant_id=$1 AND action='social.metric.store' ORDER BY id`),
  }
}

async function history() {
  currentSession.mockResolvedValueOnce(a)
  const result = await GET(new Request(`https://merchant.example.test/api/merchant/social-posts/${published}/metric-history`), {
    params: Promise.resolve({ postId: published }),
  })
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toBe('private, no-store')
  return result.json()
}

it('断开一户的一个社媒账号：回滚不留取消，提交仅撤待发内容，已发回执及可读的零与空指标不变', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests'))
  try {
    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    const fetchedAt = await seed(t, admin)
    const day = fetchedAt.slice(0, 10)
    const values = { reach: '42', engagements: '0', clicks: null }
    expect(await storeSocialPostMetricSnapshot(worker, { tenantId: a.tenantId, postId: published, day, fetchedAt, ...values })).toEqual({ status: 'stored' })
    const expected = { snapshots: [{ asOfDate: day, ...values }] }
    expect(await history()).toEqual(expected)
    const read = (owner: typeof a) => admin.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, (tx) => snapshot(tx, owner.tenantId))
    const original = await read(a)
    const other = await read(b)
    expect(original.receipts).toMatchObject([
      { post_id: published, status: 'SUCCEEDED', attempt_no: 1, external_post_id: 'fixture-archive', finished_at: new Date(fetchedAt) },
    ])
    expect(original.audit).toMatchObject([{ target_id: published, day, actor_type: 'SYSTEM' }])
    expect(original.accounts.find((row) => row.id === account)).toMatchObject({ status: 'ACTIVE', disconnected_at: null, disconnected_by: null })
    expect(original.posts.filter((p) => p.social_account_id === account).map((p) => [p.id, p.status])).toEqual([
      [published, 'PUBLISHED'],
      [post(2), 'GENERATED'],
      [post(3), 'SCHEDULED'],
      [post(6), 'GENERATED'],
      [post(7), 'GATE_PASSED'],
      [post(9), 'PLANNED'],
    ])
    expect(original.posts.find((p) => p.id === post(8))).toMatchObject({ status: 'SCHEDULED' })
    expect(other.posts).toMatchObject([{ id: otherMerchantPost, status: 'SCHEDULED' }])

    const disconnected = {
      ...original,
      accounts: original.accounts.map((row) =>
        row.id === account ? { ...row, status: 'DISCONNECTED', disconnected_at: expect.any(Date), disconnected_by: a.userId } : row,
      ),
      posts: original.posts.map((row) =>
        row.social_account_id === account && row.id !== published
          ? { ...row, status: 'CANCELLED', cancel_reason: 'ACCOUNT_DISCONNECTED', cancelled_by: a.userId, cancelled_at: expect.any(Date) }
          : row,
      ),
    }
    // The merchant changes only account status. The real triggers stamp the actor
    // and cancel pending posts in the same transaction; never set these ourselves.
    const disconnect = async (tx: Queryable) => {
      const changed = await tx.query("UPDATE social_account SET status='DISCONNECTED' WHERE tenant_id=$1 AND id=$2", [a.tenantId, account])
      expect(changed.rowCount).toBe(1)
      expect(await snapshot(tx, a.tenantId)).toEqual(disconnected)
    }
    await expect(
      admin.asTenant({ ...a, actor: 'MEMBER' }, async (tx) => {
        await disconnect(tx)
        throw new Error('Rollback after cascade')
      }),
    ).rejects.toThrow('Rollback after cascade')
    expect(await read(a)).toEqual(original)
    expect(await read(b)).toEqual(other)
    expect(await history()).toEqual(expected)

    await admin.asTenant({ ...a, actor: 'MEMBER' }, disconnect)
    expect(await read(a)).toEqual(disconnected)
    expect(await read(b)).toEqual(other)
    expect(await history()).toEqual(expected)
    expect(network).not.toHaveBeenCalled()
  } finally {
    network.mockRestore()
    await t.close()
  }
}, 120_000)
