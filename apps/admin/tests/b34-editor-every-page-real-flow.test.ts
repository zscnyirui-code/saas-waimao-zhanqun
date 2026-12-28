// Every page the editor lists for a generated and templated site can be saved, published and seen by a visitor.
// Real migrations, `admin` entry, the real editor actions; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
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

import { saveDraftAction } from '@/app/editor/actions'
import { createPageAction, restoreVersionAction, versionHistoryAction } from '@/app/editor/lifecycle-actions'
import EditorPage from '@/app/editor/page'
import { toPuckData } from '@/editor/puck-data'
import { listSitePages } from '@/server/editor-lifecycle'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { listDraftCertificationFindings } from '@/server/site-releases'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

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

describe('b34 pages in the editor', () => {
  it('saves, publishes and shows a change on every listed page', async () => {
    const shop = await openShop('every-page')
    env.session = shop
    await generate(shop)
    const current = await loadTemplateSnapshot(db, shop)
    await saveSiteTemplate(db, shop, current.siteId, {
      themeId: 'lighting-architectural',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: false,
      publish: false,
      baseUpdatedAt: current.updatedAt,
    })
    // the other kinds a site can have, whichever template made them
    for (const [route, pageType] of [
      ['/factory', 'FACTORY'],
      ['/oem', 'OEM'],
      ['/resources', 'FAQ'],
      ['/downloads', 'DOWNLOADS'],
      ['/legal-notice', 'LEGAL'],
      ['/404', 'NOT_FOUND'],
      ['/certifications', 'CUSTOM'],
    ] as const) {
      if ((await listSitePages(db, shop)).some((p) => p.route === route || (p.pageType === pageType && pageType !== 'CUSTOM'))) continue
      const made = await createPageAction({ route, pageType, locale: 'en', title: route.slice(1) })
      expect(made, route).toMatchObject({ ok: true })
    }
    const pages = (await listSitePages(db, shop)).filter((p) => p.pageType !== 'ABOUT')
    const failures: string[] = []
    for (const [n, listed] of pages.entries()) {
      const [row] = await asPlatform<{ site_id: string; draft_version: number; en: PageData }>(
        "SELECT site_id, draft_version, draft_data -> 'locales' -> 'en' AS en FROM page WHERE id = $1",
        [listed.pageId],
      )
      if (!row?.en) continue
      const marker = `Marker text ${n}`
      const data = toPuckData(row.en)
      data.content.push({
        type: 'RichText',
        props: { id: `b34-${n}`, _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: marker }] }] } },
      } as never)
      const saved = await saveDraftAction(listed.pageId, 'en', row.draft_version, data)
      if (!saved.ok) {
        failures.push(`${listed.route} (${listed.pageType}) save: ${JSON.stringify(saved)}`)
        continue
      }
      const [next] = await asPlatform<{ en: PageData }>("SELECT draft_data -> 'locales' -> 'en' AS en FROM page WHERE id = $1", [listed.pageId])
      const { files, target } = captured()
      const result = await runPublishRelease(toPuckData(next?.en as PageData), 'en', {
        target: { siteId: row.site_id, pageId: listed.pageId, expectedDraftVersion: saved.draftVersion },
        storefrontTarget: target,
      })
      if (!result.ok) failures.push(`${listed.route} (${listed.pageType}) publish: ${JSON.stringify(result)}`)
      else {
        const path = listed.pageType === 'NOT_FOUND' ? '404.html' : listed.route === '/' ? 'index.html' : `${listed.route.slice(1)}/index.html`
        if (!files.get(path)?.includes(marker))
          failures.push(`${listed.route} (${listed.pageType}) not shown; files: ${[...files.keys()].filter((f) => f.endsWith('.html')).join(' ')}`)
      }
    }
    expect(pages.map((p) => p.pageType)).toEqual(expect.arrayContaining(['HOME', 'CONTACT', 'PRIVACY']))
    expect(failures).toEqual([])

    // the same kinds keep a draft history that can be restored
    for (const type of ['CONTACT', 'PRIVACY'] as const) {
      const page = (await listSitePages(db, shop)).find((p) => p.pageType === type)
      if (!page) throw new Error(`no ${type} page`)
      const history = await versionHistoryAction(page.pageId)
      expect(history, type).toMatchObject({ ok: true })
      const earlier = page.draftVersion - 1
      const restored = await restoreVersionAction(page.pageId, earlier, page.draftVersion, 'en')
      expect(restored, type).toMatchObject({ ok: true, restoredFrom: earlier })
    }
  }, 120_000)

  it('the company page says at once that it is not edited here', async () => {
    const shop = await openShop('locked-type')
    env.session = shop
    await generate(shop)
    const [row] = await asPlatform<{ id: string }>("SELECT id FROM page WHERE tenant_id = $1 AND page_type = 'ABOUT'", [shop.tenantId])
    const html = renderToStaticMarkup(await EditorPage({ searchParams: Promise.resolve({ pageId: row?.id }) }))
    expect(html).toContain('href="/facts"')
    // a certification typed into that page is dealt with where its values are kept, not in the locked editor
    await asPlatform(
      "UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,root,props,description}', to_jsonb($2::text)) WHERE id = $1",
      [row?.id, 'Our lamps are CE certified.'],
    )
    const findings = await listDraftCertificationFindings(db, shop, 'en')
    expect(findings.map((f) => f.fixUrl)).toEqual(['/facts'])
    expect(html).not.toContain('Save draft')
  }, 120_000)
})
