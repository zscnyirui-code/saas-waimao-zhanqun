// Page item #47 /marketing/accounts: stored accounts only, per workspace, refused without the right. Real route handler,
// migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const stubs = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: stubs.getDb }))
vi.mock('@/server/session', () => ({ currentSession: stubs.session }))

import { GET } from '@/app/api/merchant/social-accounts/route'

describe('#47 social accounts', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const read = async (name: string) => {
    stubs.session.mockResolvedValue(who[name])
    const res = await GET()
    return { status: res.status, body: await res.json() }
  }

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
      // Rows the platform would write once a provider is connected
      const conn = await tx.query<{ id: string }>(
        "INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ($1, 'BUNDLE_SOCIAL', 'team-acme') RETURNING id",
        [who.owner?.tenantId],
      )
      await tx.query(
        `INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, display_name)
         VALUES ($1, $2, 'BUNDLE_SOCIAL', 'LINKEDIN', 'ext-1', 'Acme page')`,
        [who.owner?.tenantId, conn.rows[0]?.id],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('returns the stored accounts to the owner only, and nothing to another workspace', async () => {
    const own = await read('owner')
    expect(own.status).toBe(200)
    expect(own.body.accounts).toMatchObject([{ platform: 'LINKEDIN', displayName: 'Acme page', status: 'PENDING' }])
    expect((await read('sales')).status).toBe(403)
    expect(await read('other')).toEqual({ status: 200, body: { accounts: [] } })
  })
})
