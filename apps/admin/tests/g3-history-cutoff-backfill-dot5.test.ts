// G3-01/05: the merchant sees the 30 latest observed dates, not the 30 most
// recent writes or the last 30 calendar days. No provider or scheduler is involved.
import { readFileSync } from 'node:fs'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { storeSocialPostMetricSnapshot } from '@platform/db-repositories/social-post-metric-snapshot'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
const userId = 'aaaaaaaa-1111-0000-0000-000000000001'
const postId = 'a7000000-0000-0000-0000-000000000001'
type Snapshot = { asOfDate: string; reach: string; engagements: string | null; clicks: string | null }

async function seedPost(t: TestDb, admin: Db) {
  // Synthetic 0730 seed only, with a local successful attempt before the observation period.
  const sql = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
  const end = sql.indexOf('-- ---------- 1. 闸门结果')
  if (end <= 0) throw new Error('Missing 0730 synthetic seed')
  await t.admin.exec(sql.slice(0, end) + '\nRESET ALL;')
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id=$1", [tenantId])
    await tx.query(
      `INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
        SELECT tenant_id,id,content_revision,id,g,true,'rules@1' FROM social_post
        CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, postId],
    )
    await tx.query("UPDATE social_post SET status='GATE_PASSED',autopilot_grant_id=$2 WHERE id=$1", [postId, 'a6600000-0000-0000-0000-000000000001'])
  })
  await admin.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [postId])
  })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('INSERT INTO post_attempt(tenant_id,post_id,attempt_no) VALUES ($1,$2,1)', [tenantId, postId])
    await tx.query("UPDATE post_attempt SET status='SUCCEEDED',external_post_id='local-history' WHERE post_id=$1", [postId])
    await tx.query("UPDATE social_post SET status='PUBLISHED' WHERE id=$1", [postId])
  })
}

async function history(expected: Snapshot[]) {
  const url = 'https://merchant.example.test/api/merchant/social-posts/' + postId + '/metric-history'
  const res = await GET(new Request(url), { params: Promise.resolve({ postId }) })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(expected).toHaveLength(30)
  expect(await res.json()).toEqual({ snapshots: expected })
}

it('跨月补录只挤出最早一条，窗口外更正仅入库，末位更正仍区分未提供与零', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external collection'))
  // PGlite uses Date.now for statement_timestamp. Advance the fixture clock in UTC only.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T15:00:00Z'))
  try {
    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    currentSession.mockResolvedValue({ tenantId, userId })
    await seedPost(t, admin)
    const inspect = () =>
      admin.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const rows = await tx.query<Snapshot>(
          `SELECT to_char(as_of_date,'YYYY-MM-DD') AS "asOfDate",
        reach::text,engagements::text,clicks::text FROM social_post_metric
        WHERE tenant_id=$1 AND social_post_id=$2 ORDER BY as_of_date`,
          [tenantId, postId],
        )
        const audit = await tx.query<{ day: string }>(
          `SELECT metadata->>'day' AS day FROM audit_log
        WHERE tenant_id=$1 AND target_id=$2 AND actor_type='SYSTEM' AND action='social.metric.store' ORDER BY day`,
          [tenantId, postId],
        )
        return { rows: rows.rows, days: audit.rows.map((r) => r.day) }
      })
    async function save({ asOfDate, ...metrics }: Snapshot, fetchedAt: string) {
      clock.mockReturnValue(Date.parse(fetchedAt) + 1000)
      const observation = { tenantId, postId, day: asOfDate, fetchedAt, ...metrics }
      expect(await storeSocialPostMetricSnapshot(worker, observation)).toEqual({ status: 'stored' })
    }

    // 30 observations covering 59 days, leaving a gap between Dec 30 and Jan 1.
    const initial = Array.from({ length: 30 }, (_, i) => ({
      asOfDate: new Date(Date.UTC(2026, 11, 2 + 2 * i)).toISOString().slice(0, 10),
      reach: String(100 + 20 * i),
      engagements: String(i + 3),
      clicks: null,
    }))
    for (const item of initial) await save(item, item.asOfDate + 'T23:30:00.000Z')
    await history(initial.toReversed())
    const baseline = await inspect()
    expect(baseline.rows).toEqual(initial)
    expect(baseline.days).toEqual(initial.map((r) => r.asOfDate))

    const gap = { asOfDate: '2026-12-31', reach: '390', engagements: '17', clicks: '0' }
    await save(gap, '2027-02-01T10:00:00.000Z')
    const visible = [...initial.slice(1, 15), gap, ...initial.slice(15)]
    await history(visible.toReversed())
    const filled = await inspect()
    expect(filled.rows).toEqual([...initial.slice(0, 1), ...visible])
    expect(filled.days).toEqual([...baseline.days, gap.asOfDate].sort())

    // This is now the newest fetch but still the oldest observation (position 31).
    const outside = { asOfDate: '2026-12-02', reach: '97', engagements: '2', clicks: '0' }
    await save(outside, '2027-02-01T10:05:00.000Z')
    await history(visible.toReversed())
    const hidden = await inspect()
    expect(hidden.rows).toEqual([outside, ...visible])
    expect(hidden.days).toEqual([...filled.days, outside.asOfDate].sort())

    // Position 30 remains visible; the following 29 observations must not shift.
    const edge = { asOfDate: '2026-12-04', reach: '113', engagements: null, clicks: '0' }
    await save(edge, '2027-02-01T10:10:00.000Z')
    const final = [edge, ...visible.slice(1)]
    await history(final.toReversed())
    const stored = await inspect()
    expect(stored.rows).toEqual([outside, ...final])
    expect(stored.days).toEqual([...hidden.days, edge.asOfDate].sort())
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    clock.mockRestore()
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
