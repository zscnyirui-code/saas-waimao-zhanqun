// The home release status reads the stored drafts under the member's own tenant. Real migrations.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `b2600000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B, SITE_A, SITE_B] = [uid(1), uid(2), uid(3), uid(4), uid(5), uid(6)]

describe('home site status', () => {
  let tdb: TestDb
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, user, site, slug] of [
        [TENANT_A, OWNER_A, SITE_A, 'draft-a'],
        [TENANT_B, OWNER_B, SITE_B, 'draft-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
        await tx.query(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [user, `${slug}@b26.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, user])
        await tx.query('INSERT INTO site (id, tenant_id) VALUES ($1, $2)', [site, tenant])
      }
      await tx.query(
        `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, status)
         VALUES ($1, $2, 1, '1.0', '{}'::jsonb, 'AI', 'DRAFT')`,
        [TENANT_A, SITE_A],
      )
    })
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says a draft exists only for the workspace that has one', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const site = async (tenantId: string, userId: string) => (await loadAdminHomeLiveSnapshot(db, { tenantId, userId } as never))?.site
    expect(await site(TENANT_A, OWNER_A)).toMatchObject({ hasSite: true, hasDraft: true, liveReleaseCount: 0 })
    expect(await site(TENANT_B, OWNER_B)).toMatchObject({ hasSite: true, hasDraft: false })
  })
})
