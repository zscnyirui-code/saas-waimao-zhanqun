// Page item #51 /marketing: the post status tabs count stored posts, per workspace and role. Real route handler,
// migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const stubs = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: stubs.getDb }))
vi.mock('@/server/session', () => ({ currentSession: stubs.session }))

import { GET } from '@/app/api/merchant/social-posts/route'

describe('#51 marketing post board', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const read = async (name: string) => {
    stubs.session.mockResolvedValue(who[name])
    const res = await GET(new Request('https://admin.neutral-host.test/api/merchant/social-posts?status=board'))
    return { status: res.status, body: await res.json() }
  }
  const none = { pending: 0, scheduled: 0, published: 0, blocked: 0, failed: 0 }

  beforeAll(async () => {
    tdb = await createTestDb()
    stubs.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@acme.test`])
        const row = await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@acme.test`, role],
        )
        who[name as string] = row.rows[0] as { tenantId: string; userId: string }
      }
      // A post the platform tried and failed to prepare
      const tenantId = who.owner?.tenantId
      const conn = await tx.query<{ id: string }>(
        "INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ($1, 'BUNDLE_SOCIAL', 'team-acme') RETURNING id",
        [tenantId],
      )
      const account = await tx.query<{ id: string }>(
        `INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
         VALUES ($1, $2, 'BUNDLE_SOCIAL', 'LINKEDIN', 'ext-1') RETURNING id`,
        [tenantId, conn.rows[0]?.id],
      )
      const plan = await tx.query<{ id: string }>("INSERT INTO content_plan (tenant_id, week_start) VALUES ($1, '2026-12-21') RETURNING id", [tenantId])
      await tx.query(
        `INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, caption)
         VALUES ($1, $2, $3, 'LINKEDIN', 'TEXT_ONLY', 'en', '2026-12-22T09:00:00Z', 'Lamp launch')`,
        [tenantId, plan.rows[0]?.id, account.rows[0]?.id],
      )
      await tx.query("UPDATE social_post SET status = 'FAILED', failure_reason = 'generation_failed' WHERE tenant_id = $1", [tenantId])
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('counts and lists the stored posts of this workspace only', async () => {
    const own = await read('owner')
    expect(own.status).toBe(200)
    expect(own.body.counts).toEqual({ ...none, failed: 1 })
    expect(own.body.posts).toMatchObject([{ bucket: 'failed', platform: 'LINKEDIN', caption: 'Lamp launch', publishedUrl: null }])
    expect((await read('sales')).status).toBe(403)
    expect((await read('other')).body).toEqual({ counts: none, posts: [] })
  })
})
