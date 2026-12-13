// G3-01/04/05: one observed day and one synthetic historical post per channel.
// The test passes merchant GET results to the report explicitly. No live collection or automatic attribution.
import { readFileSync } from 'node:fs'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { storeSocialPostMetricSnapshot } from '@platform/db-repositories/social-post-metric-snapshot'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createMediaStudioAndOpsPanoramaSuite } from '../../../packages/growth-ops/src/index.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

// Reuse only the 0730 database seed; no social account connection or publisher.
const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
const userId = 'aaaaaaaa-1111-0000-0000-000000000001'
const facebook = {
  platform: 'facebook',
  postId: 'a7000000-0000-0000-0000-000000000001',
  grantId: 'a6600000-0000-0000-0000-000000000001',
  reach: '127',
} as const
const instagram = {
  platform: 'instagram',
  postId: 'a7000000-0000-0000-0000-000000000008',
  grantId: 'a6600000-0000-0000-0000-000000000002',
  reach: '468',
} as const
const posts = [facebook, instagram]
async function seed(t: TestDb, admin: Db) {
  const fixture = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
  const end = fixture.indexOf('-- ---------- 1. 闸门结果')
  if (end <= 0) throw new Error('Missing synthetic 0730 posts')
  await t.admin.exec(fixture.slice(0, end) + '\nRESET ALL;')
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id=$1", [tenantId])
    for (const { postId, grantId } of posts) {
      await tx.query(
        `INSERT INTO gate_result(tenant_id,post_id,post_revision,run_id,gate,passed,rule_version)
   SELECT tenant_id,id,content_revision,id,g,true,'rules@1' FROM social_post
   CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
   WHERE tenant_id=$1 AND id=$2`,
        [tenantId, postId],
      )
      await tx.query("UPDATE social_post SET status='GATE_PASSED', autopilot_grant_id=$2 WHERE id=$1", [postId, grantId])
    }
  })
  await admin.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
    for (const { postId } of posts) await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [postId])
  })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const { postId, platform } of posts) {
      await tx.query('INSERT INTO post_attempt(tenant_id,post_id,attempt_no) VALUES ($1,$2,1)', [tenantId, postId])
      await tx.query("UPDATE post_attempt SET status='SUCCEEDED',external_post_id=$2 WHERE post_id=$1", [postId, 'fixture-' + platform])
      const rows = await tx.query("UPDATE social_post SET status='PUBLISHED' WHERE id=$1 RETURNING platform", [postId])
      expect(rows.rows).toEqual([{ platform: platform.toUpperCase() }])
    }
  })
}
type Post = (typeof posts)[number]
const day = '2026-12-13'

async function readClicks({ postId, reach }: Post, expected: string | null) {
  const request = new Request('https://merchant.example.test/api/merchant/social-posts/' + postId + '/metric-history')
  const res = await GET(request, { params: Promise.resolve({ postId }) })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  const body = await res.json()
  expect(body).toEqual({ snapshots: [{ asOfDate: day, reach, engagements: '30', clicks: expected }] })
  // The reporting API accepts number|null. Only convert this fixture's small exact counts.
  const raw: string | null = body.snapshots[0].clicks
  if (raw === null) return null
  const count = Number(raw)
  expect(Number.isSafeInteger(count)).toBe(true)
  expect(String(count)).toBe(raw)
  return count
}

it('retains the Instagram attribution caveat when corrected clicks clear missing-data notices one channel at a time', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline snapshots only'))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-12T17:30:00Z'))
  try {
    const admin = createDb(t.appDriver, { entry: 'admin' })
    const worker = createDb(t.appDriver, { entry: 'worker' })
    getDb.mockResolvedValue(admin)
    currentSession.mockResolvedValue({ tenantId, userId })
    await seed(t, admin)
    clock.mockReturnValue(Date.parse('2026-12-14T12:00:00Z'))
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const store = ({ postId, reach }: Post, hour: string, clicks: string | null) =>
      storeSocialPostMetricSnapshot(worker, {
        tenantId,
        postId,
        day,
        fetchedAt: day + 'T' + hour + ':00:00.000Z',
        reach,
        engagements: '30',
        clicks,
      })
    async function compare(fb: string | null, ig: string | null) {
      // Platform and post count come from the fixtures; inquiry counts are examples, not inferred from clicks.
      const rows = suite.buildCrossPlatformSocialReport({
        stats: [
          { platform: facebook.platform, posts: 1, inquiries: 0, clicks: await readClicks(facebook, fb) },
          { platform: instagram.platform, posts: 1, inquiries: 2, clicks: await readClicks(instagram, ig) },
        ],
      }).rows
      expect(rows).toHaveLength(2)
      const social = rows.find((r) => r.platform === 'facebook')
      const image = rows.find((r) => r.platform === 'instagram')
      if (!social || !image) throw new Error('Missing platform in comparison')
      return { facebook: social, instagram: image }
    }

    expect(await store(facebook, '06', null)).toEqual({ status: 'stored' })
    expect(await store(instagram, '06', null)).toEqual({ status: 'stored' })
    const missing = await compare(null, null)
    expect(missing.facebook).toEqual({ platform: 'facebook', posts: 1, inquiries: 0, clicks: null, apiMetricGapNote: expect.stringContaining('未提供点击数') })
    expect(missing.instagram).toEqual({
      platform: 'instagram',
      posts: 1,
      inquiries: 2,
      clicks: null,
      apiMetricGapNote: expect.stringContaining('未提供点击数'),
    })
    expect(missing.instagram.apiMetricGapNote).toContain('Instagram')

    expect(await store(facebook, '09', '0')).toEqual({ status: 'stored' })
    const zero = await compare('0', null)
    expect(zero.facebook).toEqual({ platform: 'facebook', posts: 1, inquiries: 0, clicks: 0, apiMetricGapNote: null })
    expect(zero.instagram).toEqual(missing.instagram)

    expect(await store(instagram, '10', '13')).toEqual({ status: 'stored' })
    const measured = await compare('0', '13')
    expect(measured.facebook).toEqual(zero.facebook)
    expect(measured.instagram).toEqual({
      platform: 'instagram',
      posts: 1,
      inquiries: 2,
      clicks: 13,
      apiMetricGapNote: expect.stringMatching(/Instagram.*外链/),
    })
    expect(measured.instagram.apiMetricGapNote).not.toContain('未提供点击数')
    expect(missing.instagram.apiMetricGapNote).toContain(measured.instagram.apiMetricGapNote)

    expect(await store(facebook, '09', '0')).toEqual({ status: 'unchanged' })
    expect(await store(instagram, '06', null)).toEqual({ status: 'unchanged' })
    expect(await compare('0', '13')).toEqual(measured)
    const writes = await admin.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
      tx.query(
        `SELECT target_id,count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND actor_type='SYSTEM'
  AND action='social.metric.store' GROUP BY target_id ORDER BY target_id`,
        [tenantId],
      ),
    )
    expect(writes.rows).toEqual(posts.map((post) => ({ target_id: post.postId, n: 2 })))
    expect(network).not.toHaveBeenCalled()
  } finally {
    clock.mockRestore()
    network.mockRestore()
    await t.close()
  }
}, 120_000)
