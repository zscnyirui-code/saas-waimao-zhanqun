// The published header and footer come from the workspace itself: its own name on the home link, the saved navigation
// (or the pages that exist), and only a company email the merchant marked public. Real migrations, `admin` entry.
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('published header and footer', () => {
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
    const owner = session as AdminSession
    await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [owner.tenantId])
    return { session: owner, siteId: String(site?.id) }
  }
  const homeHtml = async (w: { session: AdminSession; siteId: string }) => {
    const built = await assembleMerchantSiteSpecFromDb({ db, session: w.session, siteId: w.siteId, activeLocale: 'en' })
    const artifact = compileStaticSiteRelease(
      {
        tenantId: w.session.tenantId,
        releaseId: '00000000-0000-4000-8000-000000000001',
        baseUrl: 'https://shop.example.test',
        trustLevel: built.trustLevel,
        servingState: built.servingState,
        today: '2026-01-01',
        site: built.siteSpec,
        theme: built.theme,
        confirmedFacts: new Map(),
        assets: built.assets,
        buyerPages: built.buyerPages,
        inquiryForm: built.inquiryForm,
      },
      FULL_BLOCK_REGISTRY,
    )
    const html = String((artifact.files as Record<string, { content: unknown }>)['index.html']?.content)
    const header = /<header class="site-header"[\s\S]*?<\/header>/.exec(html)?.[0] ?? ''
    const footer = /<footer[\s\S]*<\/footer>/.exec(html)?.[0] ?? ''
    const links = [...header.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => `${String(m[2]).replace(/<[^>]*>/g, '')} ${m[1]}`)
    return { links, footer }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('uses each workspace’s own name, pages, saved navigation and public email', async () => {
    const alpha = await workspace('alpha')
    const beta = await workspace('beta')
    await asPlatform(`INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, '{"email":{"value":"sales@alpha.test","public":true}}')`, [
      alpha.session.tenantId,
    ])
    await asPlatform(`INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, '{"email":{"value":"private@beta.test","public":false}}')`, [
      beta.session.tenantId,
    ])

    const a = await homeHtml(alpha)
    expect(a.links.slice(0, 4)).toEqual(['alpha Lighting /', 'Home /', 'Company /company', 'Contact /contact'])
    expect(a.footer).toContain('sales@alpha.test')

    await asPlatform(`UPDATE site SET settings = jsonb_set(settings, '{header,nav,1,label,en}', '"Our story"') WHERE tenant_id = $1`, [beta.session.tenantId])
    const b = await homeHtml(beta)
    expect(b.links.slice(0, 3)).toEqual(['beta Lighting /', 'Home /', 'Our story /company'])
    expect(b.footer).not.toMatch(/@/)
    expect(JSON.stringify(b)).not.toContain('alpha')

    await asPlatform(`UPDATE site SET settings = jsonb_set(settings, '{header,nav}', '[]') WHERE tenant_id = $1`, [beta.session.tenantId])
    expect((await homeHtml(beta)).links.slice(1, 4)).toEqual(['Home /', 'Company /company', 'Contact /contact'])
  }, 60_000)
})
