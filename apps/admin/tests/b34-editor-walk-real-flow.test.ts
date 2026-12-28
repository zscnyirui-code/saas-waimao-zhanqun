// Faults met walking the editor and language work: a site marked as a language it is not written in, a 404 page
// nobody sees, and editor screens that name the wrong page or lead nowhere.
// Real migrations, `admin` entry, the real editor actions; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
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

import { GET } from '@/app/api/releases/route'
import { createPageAction } from '@/app/editor/lifecycle-actions'
import EditorPage from '@/app/editor/page'
import { listSitePages } from '@/server/editor-lifecycle'
import { configureStorefrontPublishTarget } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveOnboardingMarkets } from '@/server/onboarding-markets'
import { triggerExplicitSitePublish } from '@/server/site-releases'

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

describe('b34 editor walk', () => {
  it.each(['de', 'es'])(
    'a workspace with only %s publishes in English, marked "en", and says so before and after',
    async (language) => {
      const shop = await openShop(`only-${language}`)
      env.session = shop
      await asPlatform('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2::text, ARRAY[$2::text])', [shop.tenantId, language])
      await generate(shop)
      const { files, target } = captured()
      configureStorefrontPublishTarget(target)
      const name = language === 'de' ? 'German' : 'Spanish'
      const checklist = await GET(new Request('http://admin.test/api/releases?draftChecks=en'))
      const told = ((await checklist.json()) as { draftLeftOut: { text: string }[] }).draftLeftOut.map((n) => n.text).join('\n')
      expect(told).toContain(name)
      expect(told).toContain('published in English')
      expect(told).not.toContain('Arabic')
      const result = await triggerExplicitSitePublish(db, shop, 'en')
      expect(result).toMatchObject({ ok: true })
      expect(result.ok ? (result.notices ?? []).map((n) => n.text).join('\n') : '').toContain('published in English')
      for (const [path, content] of files) if (path.endsWith('.html')) expect(content, path).not.toContain(`lang="${language}"`)
      expect(files.get('index.html')).toContain('lang="en"')
      expect(files.get('privacy/index.html')).toContain('lang="en"')
    },
    120_000,
  )

  it('sign-up refuses a default language the site cannot be produced in', async () => {
    const shop = await openShop('signup-de')
    env.session = shop
    await expect(
      saveOnboardingMarkets(db, shop, { sessionId: crypto.randomUUID(), targetMarkets: ['DE'], siteLocales: ['de'], defaultLocale: 'de' }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('a page typed at /404 is what a visitor who finds nothing sees', async () => {
    const shop = await openShop('own-404')
    env.session = shop
    await generate(shop)
    const created = await createPageAction({ route: '/404', pageType: 'CUSTOM', locale: 'en', title: 'Lost' })
    expect(created).toMatchObject({ ok: true })
    const page = (await listSitePages(db, shop)).find((p) => p.route === '/404')
    expect(page?.pageType).toBe('NOT_FOUND')
    await asPlatform(`UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,content}', $2::jsonb) WHERE id = $1`, [
      page?.pageId,
      JSON.stringify([
        { type: 'RichText', props: { id: 'own', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'OWN LOST TEXT' }] }] } } },
      ]),
    ])
    const { files, target } = captured()
    configureStorefrontPublishTarget(target)
    expect(await triggerExplicitSitePublish(db, shop, 'en')).toMatchObject({ ok: true })
    expect(files.get('404.html')).toContain('OWN LOST TEXT')
  }, 120_000)

  it('a page without the asked language is named, with the way to add it', async () => {
    const shop = await openShop('no-zh')
    env.session = shop
    await generate(shop)
    await asPlatform(`UPDATE site SET locales = ARRAY['en', 'zh-CN'], settings = jsonb_set(settings, '{locales}', '["en", "zh-CN"]') WHERE tenant_id = $1`, [
      shop.tenantId,
    ])
    const created = await createPageAction({ route: '/certifications', pageType: 'CUSTOM', locale: 'en', title: 'Certificates' })
    const pageId = created.ok ? created.pageId : ''
    const html = renderToStaticMarkup(await EditorPage({ searchParams: Promise.resolve({ pageId, locale: 'zh-CN' }) }))
    expect(html).toContain('/certifications')
    expect(html).toContain('href="/site/languages"')
    expect(html).not.toContain('dbMode')
  }, 120_000)

  it('the locked company page leads back to the other pages', async () => {
    const shop = await openShop('back-link')
    env.session = shop
    await generate(shop)
    const [row] = await asPlatform<{ id: string }>("SELECT id FROM page WHERE tenant_id = $1 AND page_type = 'ABOUT'", [shop.tenantId])
    const html = renderToStaticMarkup(await EditorPage({ searchParams: Promise.resolve({ pageId: row?.id }) }))
    expect(html).toContain('href="/editor"')
  }, 120_000)
})
