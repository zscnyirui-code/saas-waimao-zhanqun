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
const generate = (shop: Shop) => generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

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

describe('a new merchant under every template', () => {
  it.each(ALL_BUILTIN_THEMES.map((t) => t.id))(
    '%s publishes no example claim and no empty page',
    async (themeId) => {
      const shop = await openShop(themeId.slice(0, 40))
      env.session = shop
      await generate(shop)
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
      const [home] = await asPlatform<{ id: string; draft_version: number; en: PageData }>(
        "SELECT id, draft_version, draft_data -> 'locales' -> 'en' AS en FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
        [shop.tenantId],
      )
      const { files, target } = captured()
      const result = await runPublishRelease(toPuckData(home?.en as PageData), 'en', {
        target: { siteId: current.siteId, pageId: home?.id as string, expectedDraftVersion: home?.draft_version as number },
        storefrontTarget: target,
      })
      expect(result).toMatchObject({ ok: true })
      const html = [...files].filter(([path]) => path.endsWith('.html'))
      expect(html.length).toBeGreaterThan(5)
      const found = html.flatMap(([path, text]) => UNSTATED.filter((phrase) => text.includes(phrase)).map((phrase) => `${path}: ${phrase}`))
      expect(found).toEqual([])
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
