// A new workspace's home page: signup seeds it with the company's own name, and generating the draft site replaces an
// untouched seed (including the old sample page) but never a page the merchant saved. Real migrations, `admin` entry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { demoHomePage } from '@/app/editor/demo-page'
import { generateOnboardingDraft, starterHomePage } from '@/server/onboarding-generate'
import { createHomeDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('starter home page', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const workspace = async (slug: string) => {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug],
    )
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
    const [session] = await asPlatform<AdminSession>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, `${slug}@x.test`],
    )
    const [site] = await asPlatform<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [
      (session as AdminSession).tenantId,
    ])
    return { session: session as AdminSession, siteId: String(site?.id) }
  }
  const home = async (session: AdminSession) => {
    const [row] = await asPlatform<{ version: number; data: unknown }>(
      `SELECT draft_version AS version, draft_data AS data FROM page WHERE tenant_id = $1 AND page_type = 'HOME'`,
      [session.tenantId],
    )
    return { version: row?.version, text: JSON.stringify(row?.data) }
  }
  const generate = (session: AdminSession) =>
    generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('replaces an untouched seed and keeps a saved page', async () => {
    const fresh = await workspace('fresh')
    await createHomeDraft(db, fresh.session, fresh.siteId, 'en', starterHomePage('fresh Lighting'))
    expect((await home(fresh.session)).text).toContain('fresh Lighting')

    const old = await workspace('old')
    await createHomeDraft(db, old.session, old.siteId, 'en', demoHomePage('en'))
    await generate(old.session)
    const replaced = await home(old.session)
    expect(replaced.text).toContain('old Lighting')
    expect(replaced.text).not.toContain('sample content')

    const edited = await workspace('edited')
    const mine = demoHomePage('en')
    mine.root.props = { ...mine.root.props, title: 'My own home' }
    await createHomeDraft(db, edited.session, edited.siteId, 'en', mine)
    await generate(edited.session)
    expect(await home(edited.session)).toMatchObject({ version: 1 })
    expect((await home(edited.session)).text).toContain('My own home')
  })
})
