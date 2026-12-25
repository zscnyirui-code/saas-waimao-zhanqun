// C10-01: the privacy policy, cookie notice and terms are put together from the company's data, and the page says it is a template and
// not legal advice. C5-08 / C5-09: each language has its own legal page; Traditional Chinese is its own version, not English or Simplified.
// Real migrations, `admin` entry, the merchant publish assembly and the real site compiler.
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const LEGAL = {
  en: { template: /template/i, notAdvice: /not (?:constitute |be )?(?:formal )?legal advice/i, cookie: /cookie/i },
  'zh-CN': { template: /模板|范本/, notAdvice: /不构成(?:正式)?法律意见/, cookie: /cookie/i },
  'zh-TW': { template: /範本|模板/, notAdvice: /不構成(?:正式)?法律意見/, cookie: /cookie/i },
} as const
type Lang = keyof typeof LEGAL

describe('default legal pages on the published site', () => {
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
       VALUES ($1, $1 || ' Lighting Ltd', $1 || '照明', 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug],
    )
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
    const [session] = await asPlatform<AdminSession>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, `${slug}@x.test`],
    )
    return session as AdminSession
  }
  const siteOf = async (session: AdminSession) =>
    String((await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [session.tenantId]))[0]?.id)
  const publishedFiles = async (session: AdminSession) => {
    const built = await assembleMerchantSiteSpecFromDb({ db, session, siteId: await siteOf(session), activeLocale: 'en' })
    return compileStaticSiteRelease(
      {
        tenantId: session.tenantId,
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
    ).files as Record<string, { content: unknown }>
  }
  /** Text of the page body only: header, footer and head are not the legal document. */
  const mainText = (files: Record<string, { content: unknown }>, file: string) => {
    const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(String(files[file]?.content))?.[1]
    if (!main) throw new Error(`no page body at ${file}`)
    return main.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  }
  const expectLegalPages = (files: Record<string, { content: unknown }>, lang: Lang, names: readonly string[]) => {
    const prefix = lang === 'en' ? '' : `${lang}/`
    const privacy = mainText(files, `${prefix}privacy/index.html`)
    const terms = mainText(files, `${prefix}terms/index.html`)
    for (const [page, text] of [
      ['privacy', privacy],
      ['terms', terms],
    ] as const) {
      expect(text, `${lang} ${page}: says it is a template`).toMatch(LEGAL[lang].template)
      expect(text, `${lang} ${page}: says it is not legal advice`).toMatch(LEGAL[lang].notAdvice)
      expect(
        names.some((n) => text.includes(n)),
        `${lang} ${page}: names the company`,
      ).toBe(true)
    }
    expect(privacy, `${lang}: cookie notice`).toMatch(LEGAL[lang].cookie)
    return { privacy, terms }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('a site generated at onboarding publishes a privacy policy and terms with company name, cookie notice and template notice', async () => {
    const alpha = await workspace('alpha')
    const beta = await workspace('beta')
    for (const s of [alpha, beta])
      await generateOnboardingDraft(db, s, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const a = expectLegalPages(await publishedFiles(alpha), 'en', ['alpha Lighting Ltd'])
    const b = expectLegalPages(await publishedFiles(beta), 'en', ['beta Lighting Ltd'])
    expect(a.privacy + a.terms).not.toContain('beta')
    expect(b.privacy + b.terms).not.toContain('alpha')
  }, 60_000)

  it('pages filled in at publish time exist in English, Simplified and Traditional Chinese, each in its own words', async () => {
    const gamma = await workspace('gamma')
    await asPlatform(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN','zh-TW'])`, [gamma.tenantId])
    const files = await publishedFiles(gamma)
    const names = ['gamma Lighting Ltd', 'gamma照明']
    expectLegalPages(files, 'en', names)
    const cn = expectLegalPages(files, 'zh-CN', names)
    const tw = expectLegalPages(files, 'zh-TW', names)
    expect(tw.privacy).toContain('隱私')
    expect(tw.privacy).not.toMatch(/[们务处联仅与围内]/)
    expect(tw.terms).not.toMatch(/[产书确认为]/)
    expect(tw.privacy).not.toBe(cn.privacy)
  }, 60_000)
})
