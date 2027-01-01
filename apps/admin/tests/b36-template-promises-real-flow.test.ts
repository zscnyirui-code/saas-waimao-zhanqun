// A new merchant's site under any template publishes only what the merchant stated: example texts of the blocks are left
// out until replaced. Real migrations, onboarding draft, template switch and publish; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'
import { ALL_BUILTIN_THEMES } from '../../renderer/src/builtin-themes.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'

type Shop = { tenantId: string; userId: string; slug: string }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

const openShop = async (slug: string): Promise<Shop> => {
  const shop = { tenantId: randomUUID(), userId: randomUUID(), slug }
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  return shop
}
const generate = (shop: Shop, locale: 'en' | 'zh-CN') =>
  generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale })

const captured = () => {
  const files = new Map<string, string>()
  const target = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  return { files, target }
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

// claims nobody confirmed, and texts that only mark where the merchant's own words belong
const UNSTATED = [
  'Free samples available',
  'On-time delivery',
  'Own factory',
  'Quality control',
  'Case title',
  'Case summary',
  'OEM and ODM manufacturer',
  'Company overview',
  'About Our Factory',
  'Direct Export Manufacturing',
  '源头工厂',
  'within one business day',
  'Industrial Park',
  'Factory Location',
  'Latest from our factory',
  'PayPal',
  'T/T Bank transfer',
  'Sample &amp; Trade Order',
  'Specification Review',
  'OEM &amp; ODM Process',
  'Upcoming Trade Shows',
  'Company Milestones',
  'Engineering &amp; Sales Team',
  'Talk to an Engineer',
  'Global Trade Capabilities',
  'Model Comparison',
  'Datasheets &amp; Certificates',
  'Industry Insights',
  '>Headline<',
  '>Page title<',
  '>Question<',
  '>Answer<',
  '>Text<',
  'href="https://www.linkedin.com/"',
  'href="https://www.instagram.com/"',
]

/** A product on sale and a certificate that has been checked */
const stock = async (shop: Shop) => {
  const add = async (sql: string, params: unknown[]) => (await asPlatform<{ id: string }>(`${sql} RETURNING id`, params))[0]?.id as string
  await add("INSERT INTO product (tenant_id, name_zh, slug, status, sku) VALUES ($1, 'HighBay 150', 'highbay-150', 'ACTIVE', 'HB150')", [shop.tenantId])
  const certificate = await add(
    `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, applicable_models)
     VALUES ($1, 'CE', 'CE-778', 'Shop', true, 'AS_HOLDER', ARRAY['HB150'])`,
    [shop.tenantId],
  )
  const member = <T>(sql: string, params: unknown[]) => db.asTenant({ ...shop, actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)
  const [fact] = await member<{ id: string }>(
    `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, risk_level)
     VALUES ($1, 'COMPANY', 'cert_ce', jsonb_build_object('t', 'text', 'text', 'CE-778'), 'OWNER_INPUT', 'DRAFT', 'HIGH') RETURNING id`,
    [shop.tenantId],
  )
  await asPlatform(
    `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, checked_at, check_result)
     VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', now(), '{}')`,
    [shop.tenantId, fact?.id, certificate],
  )
  await member("UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE id = $1", [fact?.id, shop.userId])
  const [product] = await asPlatform<{ id: string }>('SELECT id FROM product WHERE tenant_id = $1', [shop.tenantId])
  const [moq] = await member<{ id: string }>(
    `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, risk_level)
     VALUES ($1, 'PRODUCT', $2, 'moq', '{"t":"number","n":50,"unit":"pcs"}'::jsonb, 'OWNER_INPUT', 'DRAFT', 'MEDIUM') RETURNING id`,
    [shop.tenantId, product?.id],
  )
  await member("UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE id = $1", [moq?.id, shop.userId])
}

/** The English words in a block's starting props */
const wordsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return /^[A-Z][^/#:{}]{2,}$/.test(value) ? [value] : []
  return value && typeof value === 'object' ? Object.values(value).flatMap(wordsOf) : []
}

describe('a new merchant under every template', () => {
  it.each(ALL_BUILTIN_THEMES.flatMap((t) => (['en', 'zh-CN'] as const).map((locale) => [t.id, locale] as const)))(
    '%s in %s publishes no example claim and no empty page',
    async (themeId, locale) => {
      const shop = await openShop(`${locale.slice(0, 2)}-${themeId}`.slice(0, 40))
      env.session = shop
      if (locale === 'zh-CN') await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'zh-CN', ARRAY['zh-CN'])", [shop.tenantId])
      await generate(shop, locale)
      await stock(shop)
      const current = await loadTemplateSnapshot(db, shop)
      await saveSiteTemplate(db, shop, current.siteId, {
        themeId,
        mode: 'switch_template',
        inquiryAccentPreset: 'indigo',
        applyScope: 'draft_only',
        rearrangeBlocks: true,
        publish: false,
        baseUpdatedAt: current.updatedAt,
      })
      const [home] = await asPlatform<{ id: string; draft_version: number; doc: PageData; default_locale: string }>(
        `SELECT p.id, p.draft_version, p.draft_data -> 'locales' -> $2::text AS doc, s.default_locale
           FROM page p JOIN site s ON s.tenant_id = p.tenant_id AND s.id = p.site_id WHERE p.tenant_id = $1 AND p.page_type = 'HOME'`,
        [shop.tenantId, locale],
      )
      expect(home?.default_locale).toBe(locale)
      const { files, target } = captured()
      const result = await runPublishRelease(toPuckData(home?.doc as PageData), locale, {
        target: { siteId: current.siteId, pageId: home?.id as string, expectedDraftVersion: home?.draft_version as number },
        storefrontTarget: target,
      })
      expect(result).toMatchObject({ ok: true })
      // a card says what its number is, as the product page does
      const list = files.get('products/index.html') as string
      expect(list).toContain(locale === 'zh-CN' ? '最小起订量 (MOQ)：50 pcs' : 'Minimum Order Quantity (MOQ): 50 pcs')
      expect(list).not.toContain('<p>50 pcs</p>')
      // headings of the basket page are in one language
      if (locale === 'zh-CN') expect(files.get('inquiry-basket/index.html')).not.toContain('Submit RFQ')
      const html = [...files].filter(([path]) => path.endsWith('.html'))
      expect(html.length).toBeGreaterThan(5)
      if (locale === 'zh-CN') {
        expect(files.get('index.html')).toContain('lang="zh-CN"')
        // the text a block is created with is English: none of it may reach a Chinese page
        const examples = FULL_BLOCK_REGISTRY.list().flatMap((def) => wordsOf(def.defaults))
        const left = html.flatMap(([path, text]) => {
          const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(text)?.[1] ?? ''
          return examples.filter((word) => main.includes(`>${word}<`)).map((word) => `${path}: ${word}`)
        })
        expect(left).toEqual([])
      }
      const found = html.flatMap(([path, text]) => UNSTATED.filter((phrase) => text.includes(phrase)).map((phrase) => `${path}: ${phrase}`))
      expect(found).toEqual([])
      // the checked certificate is on the home page or the product page, and one form asks on the contact page
      const prefix = ''
      expect([files.get(`${prefix}index.html`), files.get(`${prefix}products/highbay-150/index.html`)].join('')).toMatch(/>CE</)
      const contact = files.get('contact/index.html') ?? ''
      expect(contact.match(/<form[^>]*data-inquiry-form/g)).toHaveLength(1)
      expect(contact).not.toContain('block-consult')
      // the example product page is there to read: nothing on it can be bought, and search engines are not sent to it
      expect(files.get('products/flagship/index.html')).toContain('<meta name="robots" content="noindex')
      expect(files.get('products/flagship/index.html')).not.toContain('data-checkout')
      expect(files.get('sitemap.xml')).not.toContain('/products/flagship')
      for (const route of ['/factory', '/certifications', '/oem', '/resources']) expect(files.get('index.html')).toContain(`href="${route}"`)
      // a page left with nothing to show is not built, and nothing links to it
      expect(html.map(([path]) => path)).not.toContain('downloads/index.html')
      expect(html.filter(([, text]) => text.includes('href="/downloads"')).map(([path]) => path)).toEqual([])
      const bare = html.filter(([, text]) => {
        const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(text)?.[1] ?? ''
        return !/<h1|<h2|<form|<p[ >]/.test(main)
      })
      expect(bare.map(([path]) => path)).toEqual([])
    },
    120_000,
  )
})
