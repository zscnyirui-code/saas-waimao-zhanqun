// G3-01/05：只替换登录态和连接来源。读写均走正式入口，同一临时库，不直接造指标。
import { readFileSync } from 'node:fs'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { storeSocialPostMetricSnapshot } from '@platform/db-repositories/social-post-metric-snapshot'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const a = {
  tenantId: 'aaaaaaaa-0000-0000-0000-000000000001',
  userId: 'aaaaaaaa-1111-0000-0000-000000000001',
  postId: 'a7000000-0000-0000-0000-000000000001',
  grantId: 'a6600000-0000-0000-0000-000000000001',
}
const b = {
  tenantId: 'bbbbbbbb-0000-0000-0000-000000000002',
  userId: 'bbbbbbbb-1111-0000-0000-000000000002',
  postId: 'b7000000-0000-0000-0000-000000000001',
  grantId: 'b6600000-0000-0000-0000-000000000001',
}
let t: TestDb
let worker: Db

beforeEach(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  worker = createDb(t.appDriver, { entry: 'worker' })
  const admin = createDb(t.appDriver, { entry: 'admin' })
  getDb.mockResolvedValue(admin)

  // 只复用冻结的 0730 合成种子区段（不执行后续独立测试）；两家分别确认自己的纯文字帖。
  const fixture = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
  const end = fixture.indexOf('-- ---------- 1. 闸门结果')
  if (end <= 0) throw new Error('找不到 0730 夹具的种子区段终点')
  await t.admin.exec(fixture.slice(0, end) + '\nRESET ALL;')
  for (const { tenantId, userId, postId, grantId } of [a, b]) {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id=$1", [tenantId])
      await tx.query(
        `INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
        SELECT tenant_id,id,content_revision,$3,g,true,'rules@1'
        FROM social_post CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
        WHERE tenant_id=$1 AND id=$2`,
        [tenantId, postId, postId],
      )
      await tx.query("UPDATE social_post SET status='GATE_PASSED', autopilot_grant_id=$3 WHERE tenant_id=$1 AND id=$2", [tenantId, postId, grantId])
    })
    await admin.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [postId])
    })
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('INSERT INTO post_attempt(tenant_id,post_id,attempt_no) VALUES($1,$2,1)', [tenantId, postId])
      await tx.query("UPDATE post_attempt SET status='SUCCEEDED', external_post_id=$3 WHERE tenant_id=$1 AND post_id=$2", [tenantId, postId, postId])
      await tx.query("UPDATE social_post SET status='PUBLISHED' WHERE tenant_id=$1 AND id=$2", [tenantId, postId])
    })
  }
}, 120_000)

afterEach(async () => {
  await t?.close()
})

async function history({ tenantId, userId, postId }: typeof a) {
  currentSession.mockResolvedValueOnce({ tenantId, userId })
  const response = await GET(new Request(`http://localhost/api/merchant/social-posts/${postId}/metric-history`), { params: Promise.resolve({ postId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  return response.json()
}

async function auditDays({ tenantId, postId }: typeof a) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const { rows } = await tx.query<{ day: string }>(
      `SELECT metadata->>'day' AS day FROM audit_log
      WHERE tenant_id=$1 AND target_id=$2 AND action='social.metric.store' AND actor_type='SYSTEM' ORDER BY day`,
      [tenantId, postId],
    )
    return rows.map((r) => r.day)
  })
}

it('同日迟到和重放不改写，更正可下调；跨日仅返回实际快照，每家读取自己的累计值', async () => {
  const day = '2026-12-04'
  const original = {
    tenantId: a.tenantId,
    postId: a.postId,
    day,
    fetchedAt: '2026-12-05T09:00:00.000Z',
    reach: '9007199254740993',
    engagements: null,
    clicks: '0',
  }
  const first = { asOfDate: day, reach: '9007199254740993', engagements: null, clicks: '0' }
  expect(await history(a)).toEqual({ snapshots: [] })
  expect(await storeSocialPostMetricSnapshot(worker, original)).toEqual({ status: 'stored' })
  expect(await history(a)).toEqual({ snapshots: [first] })
  expect(await history(b)).toEqual({ snapshots: [] })

  const other = { ...original, tenantId: b.tenantId, postId: b.postId, reach: null, engagements: '2', clicks: '1' }
  expect(await storeSocialPostMetricSnapshot(worker, other)).toEqual({ status: 'stored' })
  const own = { snapshots: [{ asOfDate: day, reach: null, engagements: '2', clicks: '1' }] }
  expect(await history(b)).toEqual(own)

  const stale = { ...original, fetchedAt: '2026-12-05T08:59:59.999Z', reach: '88', clicks: null }
  expect(await storeSocialPostMetricSnapshot(worker, stale)).toEqual({ status: 'unchanged' })
  expect(await history(a)).toEqual({ snapshots: [first] })
  expect(await auditDays(a)).toEqual([day])

  const corrected = { ...original, fetchedAt: '2026-12-05T10:00:00.000Z', reach: '0', engagements: '9223372036854775807', clicks: null }
  expect(await storeSocialPostMetricSnapshot(worker, corrected)).toEqual({ status: 'stored' })
  expect(await storeSocialPostMetricSnapshot(worker, corrected)).toEqual({ status: 'unchanged' })
  const current = { asOfDate: day, reach: '0', engagements: '9223372036854775807', clicks: null }
  expect(await history(a)).toEqual({ snapshots: [current] })

  // 后取得的旧日期不能排到前面，也不能给缺报的 12 月 3 日补零。
  const backfill = { ...original, day: '2026-12-02', fetchedAt: '2026-12-06T00:00:00.000Z', reach: '5', engagements: '0', clicks: '0' }
  expect(await storeSocialPostMetricSnapshot(worker, backfill)).toEqual({ status: 'stored' })
  expect(await history(a)).toEqual({ snapshots: [current, { asOfDate: '2026-12-02', reach: '5', engagements: '0', clicks: '0' }] })
  expect(await history(b)).toEqual(own)
  expect(await auditDays(a)).toEqual([backfill.day, day, day])
  expect(await auditDays(b)).toEqual([day])
})

it('指标更新和审计共同提交：审计写入失败，后台仍见旧值；恢复后同一更正只生效一次', async () => {
  const day = '2026-12-04'
  const original = { tenantId: b.tenantId, postId: b.postId, day, fetchedAt: '2026-12-05T09:00:00.000Z', reach: '15', engagements: '2', clicks: null }
  const revised = { ...original, fetchedAt: '2026-12-05T11:00:00.000Z', clicks: '0' }
  expect(await storeSocialPostMetricSnapshot(worker, original)).toEqual({ status: 'stored' })
  const baseline = { snapshots: [{ asOfDate: day, reach: '15', engagements: '2', clicks: null }] }
  expect(await history(b)).toEqual(baseline)
  // 只在这一例的独立 PGlite 中临时增加约束，模拟审计拒写，不改迁移或既有约束。
  await t.admin.exec("ALTER TABLE audit_log ADD CONSTRAINT test_g3_snapshot_audit CHECK (action <> 'social.metric.store') NOT VALID")
  try {
    await expect(storeSocialPostMetricSnapshot(worker, revised)).rejects.toMatchObject({ code: '23514', constraint: 'test_g3_snapshot_audit' })
    expect(await history(b)).toEqual(baseline)
    expect(await auditDays(b)).toEqual([day])
  } finally {
    await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_g3_snapshot_audit')
  }
  expect(await storeSocialPostMetricSnapshot(worker, revised)).toEqual({ status: 'stored' })
  expect(await storeSocialPostMetricSnapshot(worker, revised)).toEqual({ status: 'unchanged' })
  expect(await history(b)).toEqual({ snapshots: [{ asOfDate: day, reach: '15', engagements: '2', clicks: '0' }] })
  expect(await auditDays(b)).toEqual([day, day])
})
