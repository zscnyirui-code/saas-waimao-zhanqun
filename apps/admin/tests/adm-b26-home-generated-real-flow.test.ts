// What the real first-run generator writes counts as a site draft on the home page; the starter page a signup gets does
// not. Real migrations, nothing about the site is seeded.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'
import { generateOnboardingDraft, starterHomePage } from '@/server/onboarding-generate'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `b2640000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT_A, TENANT_B, OWNER_A, OWNER_B] = [uid(1), uid(2), uid(3), uid(4)]

describe('home status after the real generator', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const site = async (tenantId: string, userId: string) => (await loadAdminHomeLiveSnapshot(db, { tenantId, userId } as never))?.site

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, user, slug] of [
        [TENANT_A, OWNER_A, 'gen-a'],
        [TENANT_B, OWNER_B, 'gen-b'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
        await tx.query(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [user, `${slug}@b26.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant, user])
        // signup provisions the site row
        await tx.query('INSERT INTO site (tenant_id) VALUES ($1)', [tenant])
      }
    })
    // as signup does
    for (const [tenantId, userId, name] of [
      [TENANT_A, OWNER_A, 'gen-a'],
      [TENANT_B, OWNER_B, 'gen-b'],
    ]) {
      const owner = { tenantId, userId } as never
      const home = await loadHomeDraft(db, owner, 'en')
      if (home.status !== 'no_page') throw new Error(home.status)
      await createHomeDraft(db, owner, home.siteId, 'en', starterHomePage(name as string))
    }
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('has no draft with only the starter page, and one after generating', async () => {
    expect(await site(TENANT_A, OWNER_A)).toMatchObject({ hasSite: true, hasDraft: false })
    await generateOnboardingDraft(db, { tenantId: TENANT_A, userId: OWNER_A } as never, {
      scheme: 'A',
      theme: 'technical',
      builtinThemeId: 'lighting-industrial',
      locale: 'en',
    })
    expect(await site(TENANT_A, OWNER_A)).toMatchObject({ hasDraft: true, liveReleaseCount: 0 })
    expect(await site(TENANT_B, OWNER_B)).toMatchObject({ hasSite: true, hasDraft: false })
  })
})
