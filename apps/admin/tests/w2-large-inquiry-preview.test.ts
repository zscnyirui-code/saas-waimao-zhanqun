// Lane "large pages", L5: the preview of the inquiry settings brings along the script file its page names, which is no
// longer the one file of the whole site. Real actions, real migrations (PGlite with row level security).
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { compileSitePreviewWithPersistedInquirySettings } from '@/server/c3-inquiry-settings'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { libraryPart, pageOf } from '../../renderer/tests/w2-large-page.ts'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('the preview has no script left to fetch, and the code of its own block is in it', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'large-inquiry', 'Large Lighting', 'Large Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@large-inquiry.test', 'Owner')", [session.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
    await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  })
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const home = await loadHomeDraft(db, session, 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no draft')
  const page = pageOf(libraryPart('Tabs', 1, 'en'), libraryPart('InquiryForm', 2, 'en')) as PageData

  const seen = await compileSitePreviewWithPersistedInquirySettings({ db, session, siteId: home.siteId, locale: 'en', activePageData: page })

  expect(seen.html).not.toMatch(/<script[^>]+src="\/assets/)
  expect(seen.html).toContain('[data-tab-list]')
  expect(seen.html).toContain('form[data-inquiry-form]')
}, 120_000)
