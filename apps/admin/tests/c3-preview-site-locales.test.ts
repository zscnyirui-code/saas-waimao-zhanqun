// C3-PREVIEW-SITE-LOCALES（C3-09 / C5-09）：
// 独立验收测试：隔离 PGlite 库合成主站与首页，真实 previewAction 按本站已启用语言列表与默认语言生成语言切换入口与默认路径，
// 并与本地发布编译（assembleMerchantSiteSpecFromDb + compileSite）逐项对齐：
//   1) 仅 en 时无语言切换器（无 [data-lang-switcher]），品牌首页链接为 /；
//   2) 英简双语且默认 zh-CN 时，简中路径 /、英文路径 /en，各语种预览均有唯一正确 aria-current="page"；
//   3) 保留站点基础主题与临时覆盖项，且预览只读不改站点设置；
//   4) 无库或无站点时保留原有演示双语回退（默认 en：/ 与 /zh-CN）。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { ThemeOverrides } from '@platform/sitespec'
import { coreRegistry } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { previewAction } from '../src/app/editor/actions'
import { demoHomePage, type EditorLocale } from '../src/app/editor/demo-page'
import { fromPuckData } from '../src/editor/puck-data'
import { assembleMerchantSiteSpecFromDb } from '../src/server/merchant-site-compile'

const { getDb, requireSession } = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireSession: vi.fn(),
}))

vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN' }))

interface SwitcherLink {
  readonly href: string
  readonly label: string
  readonly current: boolean
}

function extractLangSwitcher(html: string): { present: boolean; links: SwitcherLink[] } {
  const match = /<div\b[^>]*data-lang-switcher="true"[^>]*>([\s\S]*?)<\/div>/i.exec(html)
  if (!match?.[1]) return { present: false, links: [] }
  const links: SwitcherLink[] = []
  for (const a of match[1].matchAll(/<a\b([^>]*)>([^<]*)<\/a>/gi)) {
    const attrs = a[1] ?? ''
    const label = (a[2] ?? '').trim()
    const href = /\bhref="([^"]*)"/i.exec(attrs)?.[1] ?? ''
    const current = /\baria-current="page"/i.test(attrs)
    links.push({ href, label, current })
  }
  return { present: true, links }
}

function extractBrandHomeHref(html: string): string | null {
  return /<a\b[^>]*class="[^"]*\bbrand-link\b[^"]*"[^>]*\bhref="([^"]*)"/i.exec(html)?.[1] ?? null
}

function extractHtmlLang(html: string): string | null {
  return /<html\b[^>]*\blang="([^"]+)"/i.exec(html)?.[1] ?? null
}

function extractRootCssVar(html: string, name: string): string | null {
  const css = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi), (m) => m[1]).join('\n')
  const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`${escaped}\\s*:\\s*([^;]+);`).exec(root)?.[1]?.trim().toLowerCase() ?? null
}

describe('C3-PREVIEW-SITE-LOCALES — 首页整页预览按主站语言列表和默认语言生成切换入口', () => {
  let fixture: TestDb
  const fetchSpy = vi.fn(async () => {
    throw new Error('Offline preview must not call fetch')
  })

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    requireSession.mockReset()
    getDb.mockReset().mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    vi.stubGlobal('fetch', fetchSpy.mockClear())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  async function setupPrimarySite(params: { defaultLocale: string; locales: string[]; themeId?: string | null }) {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const siteId = randomUUID()
    const homePageId = randomUUID()
    const settings =
      params.themeId === null
        ? null
        : {
            ...buildDemoSiteSpec().settings,
            defaultLocale: params.defaultLocale,
            locales: params.locales,
            ...(params.themeId ? { theme: { id: params.themeId } } : {}),
          }

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Locale Preview Co Ltd', '语种预览测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, `loc-prev-${tenantId.slice(0, 8)}`],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, $2, 'Locale Owner')`,
        [userId, `owner-${userId.slice(0, 8)}@example.test`],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`,
        [tenantId, userId],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales, settings)
         VALUES ($1::uuid, $2::uuid, $3, $4::text[], $5::jsonb)`,
        [siteId, tenantId, params.defaultLocale, params.locales, settings ? JSON.stringify(settings) : null],
      )
      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, page_type, route, draft_data)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'HOME', '/', $4::jsonb)`,
        [homePageId, tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: {} })],
      )
    })

    const session = { tenantId, userId }
    requireSession.mockResolvedValue(session)
    return { session, siteId, homePageId }
  }

  async function compileLocalPublishHome(params: {
    session: { tenantId: string; userId: string }
    siteId: string
    homePageId: string
    locale: EditorLocale
    puckPage: ReturnType<typeof demoHomePage>
  }): Promise<string> {
    const parsed = fromPuckData(params.puckPage, coreRegistry)
    if (!parsed.ok) throw new Error(`Invalid fixture puck data: ${parsed.issues.join('; ')}`)
    const db = createEntryDb(fixture.appDriver, 'admin')
    const assembled = await assembleMerchantSiteSpecFromDb({
      db,
      session: params.session,
      siteId: params.siteId,
      activeLocale: params.locale,
      activeHomePage: parsed.page,
      activeHomePageId: params.homePageId,
      activeHomeRoute: '/',
    })
    const compiled = compileStaticSiteRelease(
      {
        tenantId: params.session.tenantId,
        releaseId: randomUUID(),
        baseUrl: `https://${assembled.tenantSlug}.example.test`,
        trustLevel: assembled.trustLevel,
        servingState: assembled.servingState,
        today: '2026-12-15',
        site: assembled.siteSpec,
        theme: assembled.theme,
        confirmedFacts: new Map(),
        assets: assembled.assets,
        buyerPages: assembled.buyerPages,
      },
      FULL_BLOCK_REGISTRY,
    )
    const filePath = params.locale === assembled.defaultLocale ? 'index.html' : `${params.locale}/index.html`
    const file = compiled.files[filePath]
    if (!file) throw new Error(`Missing compiled file ${filePath}`)
    return file.content
  }

  it('1. 仅启用 en 的主站：previewAction 与本地发布编译一致，无语言切换器且首页链接为 /', async () => {
    const { session, siteId, homePageId } = await setupPrimarySite({
      defaultLocale: 'en',
      locales: ['en'],
    })

    const pageEn = demoHomePage('en')
    const preview = await previewAction(pageEn, 'en')
    expect(preview.ok).toBe(true)
    if (!preview.ok) return

    const publishHtml = await compileLocalPublishHome({
      session,
      siteId,
      homePageId,
      locale: 'en',
      puckPage: pageEn,
    })

    const previewSwitcher = extractLangSwitcher(preview.html)
    const publishSwitcher = extractLangSwitcher(publishHtml)

    expect(previewSwitcher.present).toBe(false)
    expect(previewSwitcher.links).toEqual([])
    expect(previewSwitcher).toEqual(publishSwitcher)
    expect(extractHtmlLang(preview.html)).toBe('en')
    expect(extractBrandHomeHref(preview.html)).toBe('/')
    expect(extractBrandHomeHref(preview.html)).toBe(extractBrandHomeHref(publishHtml))
  })

  it('2. 英简双语且默认 zh-CN 的主站：简中 /、英文 /en，双语预览唯一当前语均与本地发布编译一致', async () => {
    const { session, siteId, homePageId } = await setupPrimarySite({
      defaultLocale: 'zh-CN',
      locales: ['en', 'zh-CN'],
    })

    // 预览默认语种 zh-CN
    const pageZh = demoHomePage('zh-CN')
    const previewZh = await previewAction(pageZh, 'zh-CN')
    expect(previewZh.ok).toBe(true)
    if (!previewZh.ok) return

    const publishZh = await compileLocalPublishHome({
      session,
      siteId,
      homePageId,
      locale: 'zh-CN',
      puckPage: pageZh,
    })

    const zhSwitcher = extractLangSwitcher(previewZh.html)
    const pubZhSwitcher = extractLangSwitcher(publishZh)
    expect(zhSwitcher.present).toBe(true)
    expect(zhSwitcher.links).toEqual(pubZhSwitcher.links)
    expect(zhSwitcher.links.filter((l) => l.current)).toEqual([{ href: '/', label: 'ZH-CN', current: true }])
    expect(zhSwitcher.links.find((l) => l.label === 'EN')).toEqual({ href: '/en', label: 'EN', current: false })
    expect(extractHtmlLang(previewZh.html)).toBe('zh-CN')
    expect(extractBrandHomeHref(previewZh.html)).toBe('/')

    // 预览非默认语种 en
    const pageEn = demoHomePage('en')
    const previewEn = await previewAction(pageEn, 'en')
    expect(previewEn.ok).toBe(true)
    if (!previewEn.ok) return

    const publishEn = await compileLocalPublishHome({
      session,
      siteId,
      homePageId,
      locale: 'en',
      puckPage: pageEn,
    })

    const enSwitcher = extractLangSwitcher(previewEn.html)
    const pubEnSwitcher = extractLangSwitcher(publishEn)
    expect(enSwitcher.present).toBe(true)
    expect(enSwitcher.links).toEqual(pubEnSwitcher.links)
    expect(enSwitcher.links.filter((l) => l.current)).toEqual([{ href: '/en', label: 'EN', current: true }])
    expect(enSwitcher.links.find((l) => l.label === 'ZH-CN')).toEqual({ href: '/', label: 'ZH-CN', current: false })
    expect(extractHtmlLang(previewEn.html)).toBe('en')
    expect(extractBrandHomeHref(previewEn.html)).toBe('/en')
  })

  it('3. 保留主题覆盖且不修改数据库站点设置；无库时保留原演示双语回退', async () => {
    const { siteId } = await setupPrimarySite({
      defaultLocale: 'zh-CN',
      locales: ['zh-CN', 'en'],
      themeId: 'machinery-midnight',
    })

    const beforeSite = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT default_locale, locales, settings FROM site WHERE id = $1::uuid', [siteId])).rows[0]
    })

    const overrides: ThemeOverrides = { color: { primary: '#0f766e' } }
    const previewWithOverride = await previewAction(demoHomePage('en'), 'en', overrides)
    expect(previewWithOverride.ok).toBe(true)
    if (!previewWithOverride.ok) return

    expect(extractRootCssVar(previewWithOverride.html, '--color-primary')).toBe('#0f766e')
    expect(extractRootCssVar(previewWithOverride.html, '--color-bg')).toBe('#0b1120')
    const sw = extractLangSwitcher(previewWithOverride.html)
    expect(sw.links.filter((l) => l.current)).toEqual([{ href: '/en', label: 'EN', current: true }])
    expect(sw.links.find((l) => l.label === 'ZH-CN')).toEqual({ href: '/', label: 'ZH-CN', current: false })

    // 预览只读，不得改动库内 site 记录
    const afterSite = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT default_locale, locales, settings FROM site WHERE id = $1::uuid', [siteId])).rows[0]
    })
    expect(afterSite).toEqual(beforeSite)

    // 无库回退：恢复演示默认双语（en 为 /，zh-CN 为 /zh-CN）
    requireSession.mockResolvedValue({ tenantId: randomUUID(), userId: randomUUID() })
    getDb.mockRejectedValue(new Error('Offline fixture DB'))

    const fallbackEn = await previewAction(demoHomePage('en'), 'en')
    expect(fallbackEn.ok).toBe(true)
    if (!fallbackEn.ok) return
    const fbSw = extractLangSwitcher(fallbackEn.html)
    expect(fbSw.present).toBe(true)
    expect(fbSw.links.filter((l) => l.current)).toEqual([{ href: '/', label: 'EN', current: true }])
    expect(fbSw.links.find((l) => l.label === 'ZH-CN')).toEqual({ href: '/zh-CN', label: 'ZH-CN', current: false })
  })
})
