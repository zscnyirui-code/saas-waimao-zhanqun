// C1: a brand-new merchant's published buyer pages must not show or link pages and process claims nobody provided,
// and their menu is the merchant's own. Real migrations, `admin` entry role, the real draft generator and compile.
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const INVENTED = [
  'IQC',
  'IPQC',
  'OQC',
  'Pilot Run',
  'Specification Review',
  '来料检验',
  '试产与质检确认',
  'Factory &amp; QC',
  'OEM / ODM',
  '/factory',
  '/oem-odm',
  '/downloads',
]

describe('buyer pages of a new merchant', () => {
  let tdb: TestDb
  let db: Db
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  async function merchant(slug: string, facts: readonly { key: string; subject: 'COMPANY'; value: unknown }[]) {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
    const [session] = await asPlatform<AdminSession>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, `${slug}@x.test`],
    )
    const who = session as AdminSession
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1::uuid)', [who.tenantId])
    const [site] = await asPlatform<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [
      who.tenantId,
    ])
    const repos = createPgDatabaseRepositories(db)
    for (const fact of facts) {
      const draft = await repos.createDraftFactInDb({
        ...who,
        subjectType: fact.subject,
        subjectId: null,
        attributeKey: fact.key,
        origin: 'OWNER_INPUT',
        value: fact.value as { t: 'number'; n: number },
      })
      await repos.confirmFactInDb({ tenantId: who.tenantId, actor: { type: 'USER', id: who.userId }, factId: draft.id })
    }
    await generateOnboardingDraft(db, who, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    // the second language is opened after the draft was generated
    await asPlatform(`UPDATE site SET locales = ARRAY['en','zh-CN'], settings = jsonb_set(settings, '{locales}', '["en","zh-CN"]') WHERE id = $1::uuid`, [
      site?.id,
    ])
    const assembled = await assembleMerchantSiteSpecFromDb({ db, session: who, siteId: String(site?.id), activeLocale: 'en' })
    return compileStaticSiteRelease(
      {
        tenantId: who.tenantId,
        releaseId: '00000000-0000-4000-8000-000000000001',
        baseUrl: `https://${slug}.sites.neutral-host.test`,
        trustLevel: assembled.trustLevel,
        servingState: assembled.servingState,
        today: new Date().toISOString().slice(0, 10),
        site: assembled.siteSpec,
        theme: assembled.theme,
        confirmedFacts: await loadConfirmedFactsForSiteSpec({ repos, session: who, siteSpec: assembled.siteSpec }),
        assets: assembled.assets,
        buyerPages: assembled.buyerPages,
      },
      FULL_BLOCK_REGISTRY,
    ).files
  }

  const menu = (html: string) =>
    [...(/<ul class="(?:bt-)?nav-list">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '').matchAll(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(
      (m) => `${m[2]} ${m[1]}`,
    )

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('publishes and links nothing the merchant never provided, and copies the site menu', async () => {
    const files = await merchant('bare', [])
    for (const prefix of ['', 'zh-CN/']) {
      for (const page of ['factory', 'oem-odm', 'downloads']) expect(files[`${prefix}${page}/index.html`], `${prefix}${page}`).toBeUndefined()
      const home = files[`${prefix}index.html`]?.content ?? ''
      for (const page of ['inquiry-basket', 'quote', 'quote/checkout']) {
        const html = files[`${prefix}${page}/index.html`]?.content ?? ''
        expect(menu(html), `${prefix}${page}`).toEqual(menu(home))
        for (const text of INVENTED) expect(html).not.toContain(text)
      }
      expect(menu(home).length).toBeGreaterThan(2)
    }
  }, 60_000)

  it('keeps the pages the merchant did provide, without invented process steps', async () => {
    const files = await merchant('stocked', [
      { key: 'employee_count', subject: 'COMPANY', value: { t: 'number', n: 210 } },
      { key: 'faq_sample_lead_time', subject: 'COMPANY', value: { t: 'text', text: 'Seven days' } },
    ])
    const factory = files['factory/index.html']?.content ?? ''
    expect(factory).toContain('210')
    expect(factory.replace(/<(style|script)[\s\S]*?<\/\1>/g, '')).not.toMatch(/verified|certif/i)
    expect(files['inquiry-basket/index.html']?.content).not.toContain('MX record')
    for (const text of ['IQC', 'IPQC', 'OQC']) expect(factory).not.toContain(text)
    expect(files['downloads/index.html']?.content).toContain('Seven days')
    expect(files['oem-odm/index.html']).toBeUndefined()
    // one menu on every published page, leading to the pages that exist
    for (const prefix of ['', 'zh-CN/']) {
      const home = menu(files[`${prefix}index.html`]?.content ?? '')
      const at = prefix ? '/zh-CN' : ''
      expect(home.map((entry) => entry.split(' ').at(-1))).toEqual(expect.arrayContaining([`${at}/factory`, `${at}/downloads`]))
      for (const page of ['company', 'contact', 'privacy', 'factory', 'downloads', 'inquiry-basket', 'quote'])
        expect(menu(files[`${prefix}${page}/index.html`]?.content ?? ''), `${prefix}${page}`).toEqual(home)
    }
    expect(files['zh-CN/index.html']?.content).toContain('发送询盘')
    expect(files['zh-CN/index.html']?.content).not.toContain('Company information')
  }, 60_000)
})
