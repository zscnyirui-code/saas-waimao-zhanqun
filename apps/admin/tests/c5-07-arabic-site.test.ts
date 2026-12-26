// C5-07：商户给网站加阿拉伯语、逐页录入译文、发布；线上 /ar/ 是从右到左的阿拉伯语页面。真实迁移、真实入口、真实编译与落盘。
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { demoHomePage } from '../src/app/editor/demo-page'
import { executeEditorAtomicPublish } from '../src/app/editor/static-root-publish'
import { publishLanguagesAction, saveTranslationAction, setLanguageAction } from '../src/app/site/languages/actions'
import LanguagesPage from '../src/app/site/languages/page'
import { resetDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('redirect'), { url })
  },
}))

let tdb: TestDb
let root: string
const owner = { tenantId: '', userId: '' }
const outsider = { tenantId: '', userId: '' }
let siteId = ''

async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}
const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

async function seed(slug: string, who: typeof owner) {
  who.tenantId = await id(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'Lumen Export Co., Ltd.', '流明出口', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  who.userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${slug}@example.test`, 'Owner'])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [who.tenantId, who.userId])
  return id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [who.tenantId])
}

const url = async (action: Promise<void>): Promise<string> =>
  action.then(
    () => '',
    (e: { url?: string }) => decodeURIComponent(e.url ?? String(e)).replaceAll('+', ' '),
  )
const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [k, v] of Object.entries(fields)) data.set(k, v)
  return data
}
const AR = 'نص عربي للموقع'

async function liveFiles(): Promise<Map<string, string>> {
  const release = await id('SELECT current_release_id AS id FROM site WHERE id = $1', [siteId])
  const dir = path.join(root, 'objects', 'releases', owner.tenantId, release)
  const out = new Map<string, string>()
  for (const name of await readdir(dir, { recursive: true })) {
    if (/\.(html|css)$/.test(name)) out.set(name, await readFile(path.join(dir, name), 'utf8'))
  }
  return out
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'c507-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  siteId = await seed('lumen-ar', owner)
  await seed('other-co', outsider)
  const db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  mocks.session.mockResolvedValue(owner)
  await createHomeDraft(db, owner, siteId, 'en', demoHomePage('en'))
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
  await rm(root, { recursive: true, force: true })
})

describe('C5-07 Arabic site', () => {
  it('adds Arabic, refuses to publish until every page is translated, then serves mirrored /ar/ pages', async () => {
    const db = await mocks.getDb()
    expect(await url(setLanguageAction(form({ locale: 'ar' })))).toContain('done=language')
    const state = await loadSiteTranslation(db, owner)
    expect(state?.secondLocale).toBe('ar')
    expect(state?.pages.map((p) => p.type)).toEqual(['HOME', 'CONTACT', 'PRIVACY', 'TERMS', 'NOT_FOUND'])
    const home = state?.pages[0]
    expect(home?.strings.length).toBeGreaterThan(5)
    expect(home?.strings.every((s) => s.target === '')).toBe(true)

    const screen = renderToStaticMarkup(await LanguagesPage({}))
    expect(screen).toContain('lang="ar" dir="rtl"')
    expect(screen).toContain('left to translate')
    expect(await url(publishLanguagesAction())).toContain('error=missing')

    // 默认语言照常能发，缺译的阿拉伯语不会混进线上版本
    const en = await loadHomeDraft(db, owner, 'en')
    if (en.status !== 'ok' || !en.page) throw new Error('no home')
    const first = await executeEditorAtomicPublish(en.page, 'en', {
      hasExplicitTarget: true,
      target: { siteId, pageId: en.pageId, expectedDraftVersion: en.draftVersion },
    })
    expect(first).toMatchObject({ ok: true })
    expect([...(await liveFiles()).keys()].filter((f) => f.startsWith('ar/'))).toEqual([])

    // 一处没填，整页不存
    const partial = await savePageTranslation(db, owner, { pageKey: home?.key ?? '', values: { [home?.strings[0]?.key ?? '']: AR } })
    expect(partial).toMatchObject({ ok: false, missing: (home?.strings.length ?? 0) - 1 })

    for (const page of state?.pages ?? []) {
      const values = Object.fromEntries(page.strings.map((s) => [`t:${s.key}`, AR.slice(0, s.maxLength)]))
      expect(await url(saveTranslationAction(form({ pageKey: page.key, ...values })))).toContain('done=saved')
    }
    const after = await loadSiteTranslation(db, owner)
    expect(after?.pages.flatMap((p) => p.strings.filter((s) => s.target === ''))).toEqual([])

    // 语言加上之前就存过的导航只有英文；内置名称要跟着出阿拉伯语
    const [page] = await sql<{ id: string }>("SELECT id FROM page WHERE site_id = $1 AND page_type = 'HOME'", [siteId])
    // 数据库只收结构版本、主题、语言三样对得上的设置
    const shape = `jsonb_build_object('schemaVersion', 1, 'theme', jsonb_build_object('id', 'industrial'), 'defaultLocale', default_locale, 'locales', to_jsonb(locales))`
    await sql(`UPDATE site SET settings = ${shape} || coalesce(settings, '{}'::jsonb) || jsonb_build_object('header', $2::jsonb) WHERE id = $1`, [
      siteId,
      JSON.stringify({ nav: [{ label: { en: 'Home' }, link: { kind: 'page', pageId: page?.id } }] }),
    ])

    expect(await url(publishLanguagesAction())).toContain('done=published')
    const files = await liveFiles()
    for (const file of ['ar/index.html', 'ar/contact/index.html', 'ar/privacy/index.html', 'ar/terms/index.html']) {
      const html = files.get(file) ?? ''
      expect(html, file).toContain('<html lang="ar" dir="rtl">')
      expect(html, file).toContain(AR)
      expect(html.match(/<nav[\s\S]*?<\/nav>/)?.[0], file).toContain('الرئيسية')
    }
    const arHome = files.get('ar/index.html') ?? ''
    expect(arHome).toContain('الرئيسية')
    expect(arHome).toContain('<a href="/">EN</a>')
    expect(arHome).toContain('البريد الإلكتروني')
    expect(arHome).not.toMatch(/>(Home|Contact|Inquire Now|Name|Email|Message)</)
    const enHome = files.get('index.html') ?? ''
    // 公司名本身以句点结尾时，页脚版权行不再多加一个
    expect(enHome).toContain('Lumen Export Co., Ltd. All rights reserved.')
    expect(enHome).toContain('<html lang="en">')
    expect(enHome).toContain('<a href="/ar">AR</a>')
  }, 120_000)

  it('does not let another workspace read or write these translations', async () => {
    const db = await mocks.getDb()
    const homePage = await id("SELECT id FROM page WHERE tenant_id = $1 AND page_type = 'HOME'", [owner.tenantId])
    await setSecondLocale(db, outsider, 'ar')
    expect((await loadSiteTranslation(db, outsider))?.pages).toEqual([])
    await expect(savePageTranslation(db, outsider, { pageKey: homePage, values: {} })).rejects.toMatchObject({ code: 'not_found' })
    await expect(setSecondLocale(db, { tenantId: owner.tenantId, userId: outsider.userId }, null)).rejects.toThrow()
  })
})
