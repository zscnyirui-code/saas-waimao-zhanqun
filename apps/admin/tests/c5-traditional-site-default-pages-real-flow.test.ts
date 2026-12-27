// C5-09 / C5-08: a workspace that picks English, Simplified and Traditional Chinese during setup gets a Traditional
// version in Traditional wording, not English legal pages and Simplified menus. Real migrations, `admin` entry,
// real draft generation, real site compile.
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { setSecondLocale } from '@/server/site-translation'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

// Characters that exist only in Simplified Chinese; the Traditional forms are 頁聯們獲報價詢盤務條產...
const SIMPLIFIED_ONLY = /[页联们获报价询盘务条产无资讯则网国电话邮绍业认为规参数处隐权实际输请问访运发单质户仅复贸终联团队术馈签订货书议须经过]/g
const DRAFT = { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' } as const

describe('Traditional Chinese version of a new site', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  const workspace = async (slug: string, nameZh: string, locales: string[]) => {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $2, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug, nameZh],
    )
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
    const [session] = await asPlatform<AdminSession>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, `${slug}@x.test`],
    )
    const owner = session as AdminSession
    const [site] = await asPlatform<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', $2) RETURNING id`, [
      owner.tenantId,
      locales,
    ])
    return { session: owner, siteId: String(site?.id) }
  }

  const compile = async (w: { session: AdminSession; siteId: string }) => {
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
    return artifact.files as Record<string, { content: unknown }>
  }

  /** What a buyer reads on the page: tab title, search description, visible text and the message shown after sending. */
  const readable = (files: Record<string, { content: unknown }>, file: string): string => {
    const html = String(files[file]?.content ?? '')
    expect(html, `${file} is published`).toContain('<html lang="')
    const attrs = [
      /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? '',
      ...[...html.matchAll(/data-success-message="([^"]*)"/g)].map((m) => m[1] ?? ''),
    ]
    const text = html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')
      .replace(/<div class="lang-switcher"[\s\S]*?<\/div>/g, ' ')
      .replace(/<[^>]*>/g, ' ')
    return [...attrs, text].join(' ').replace(/\s+/g, ' ')
  }
  // "Cookie", the names of the consent cookie and of the chat number in the browser, and the names of services the privacy text must name stay as they are; any other English is a leftover.
  const KEPT = ['Cookie', 'YouTube', 'Vimeo', 'Cloudflare']
  const englishWords = (text: string) =>
    [...new Set(text.replace(/sp_buyer_consent|buyer-chat-key/g, ' ').match(/[A-Za-z]{3,}/g) ?? [])].filter((word) => !KEPT.includes(word))
  const simplified = (text: string) => [...new Set(text.match(SIMPLIFIED_ONLY) ?? [])]

  const PAGES = ['index.html', 'company/index.html', 'contact/index.html', 'privacy/index.html', 'terms/index.html', '404.html']

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('shows Traditional wording on every page created during setup', async () => {
    const w = await workspace('alpha', '亮達照明', ['en', 'zh-CN', 'zh-TW'])
    await generateOnboardingDraft(db, w.session, DRAFT)
    const files = await compile(w)

    const found = Object.fromEntries(
      PAGES.map((page) => {
        const text = readable(files, `zh-TW/${page}`)
        expect(text, page).toContain('亮達照明')
        return [page, { english: englishWords(text), simplified: simplified(text) }]
      }),
    )
    expect(found).toEqual(Object.fromEntries(PAGES.map((page) => [page, { english: [], simplified: [] }])))
    expect(String(files['zh-TW/privacy/index.html']?.content)).toContain('<html lang="zh-TW">')
  }, 60_000)

  it('leaves the English and Simplified versions in their own language', async () => {
    const w = await workspace('beta', '光合照明', ['en', 'zh-CN', 'zh-TW'])
    await generateOnboardingDraft(db, w.session, DRAFT)
    const files = await compile(w)
    expect(readable(files, 'privacy/index.html')).toContain('Privacy Policy')
    expect(readable(files, 'contact/index.html')).toContain('Send Us an Inquiry')
    expect(readable(files, 'zh-CN/privacy/index.html')).toContain('我们仅在回复商务询盘')
    expect(readable(files, 'zh-CN/contact/index.html')).toContain('发送商务询盘')
    expect(readable(files, 'zh-CN/contact/index.html')).not.toContain('聯絡')
    // another workspace's name never appears
    expect(readable(files, 'zh-TW/index.html')).not.toContain('亮達照明')
  }, 60_000)

  it('also uses Traditional wording when the language is added later and those pages were never opened', async () => {
    const w = await workspace('gamma', '晨星照明', ['en'])
    await setSecondLocale(db, w.session, 'zh-TW')
    const files = await compile(w)
    for (const page of ['contact/index.html', 'privacy/index.html', 'terms/index.html', '404.html']) {
      const text = readable(files, `zh-TW/${page}`)
      expect({ page, english: englishWords(text), simplified: simplified(text) }).toEqual({ page, english: [], simplified: [] })
    }
  }, 60_000)

  it('generating again changes no page', async () => {
    const w = await workspace('delta', '遠山照明', ['en', 'zh-CN', 'zh-TW'])
    const versions = () => asPlatform('SELECT route, draft_version, draft_data FROM page WHERE tenant_id = $1 ORDER BY route', [w.session.tenantId])
    await generateOnboardingDraft(db, w.session, DRAFT)
    const first = await versions()
    expect(first).toHaveLength(5)
    await generateOnboardingDraft(db, w.session, DRAFT)
    expect(await versions()).toEqual(first)
  }, 60_000)
})
