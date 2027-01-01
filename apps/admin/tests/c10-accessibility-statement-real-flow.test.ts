// C10-08: every merchant site gets an accessibility statement that is generated automatically and follows the theme.
// It is made from the merchant's own data, reachable from the footer in each site language, offers a way to report a barrier,
// and claims nothing the published site does not do. Real migrations, `admin` entry, merchant publish assembly, real site compiler.
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { applyOverrides, checkContrast, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSitePage } from '@/server/editor-lifecycle'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Files = Record<string, { content: unknown }>
const LANGS = {
  en: { prefix: '', name: /accessibility/i, contrast: /contrast/i },
  'zh-CN': { prefix: 'zh-CN/', name: /无障碍/, contrast: /对比度/ },
  'zh-TW': { prefix: 'zh-TW/', name: /無障礙/, contrast: /對比/ },
} as const
type Lang = keyof typeof LANGS

/** Sentences that claim a standard, a certificate or full accessibility. Saying "not" (not audited, does not claim ...) is honest and allowed. */
const conformanceClaims = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|[。！？]/)
    .filter((s) =>
      /\bconform|\bcompl(?:y|ies|iant|iance)\b|\bcertifi|\bfully accessible|\baccessible to (?:all|everyone)|\bmeets?\b[^.]*\b(?:WCAG|standard)|\b(?:all|every)\b[^.]*\bimages?\b|符合|达到[^。]*(?:WCAG|标准|AA)|達到[^。]*(?:WCAG|標準|AA)|认证|認證|完全无障碍|完全無障礙|所有图片|所有圖片/i.test(
        s,
      ),
    )
    .filter((s) => !/\bnot\b|\bno\b|n't\b|\bnor\b|\bneither\b|未|不|没有|沒有|并非|並非/i.test(s))

describe('accessibility statement on the published site', () => {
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
  const onboard = async (slug: string) => {
    const session = await workspace(slug)
    await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    return session
  }
  const publish = async (session: AdminSession) => {
    const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [session.tenantId])
    const built = await assembleMerchantSiteSpecFromDb({ db, session, siteId: String(site?.id), activeLocale: 'en' })
    const files = compileStaticSiteRelease(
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
    ).files as Files
    const settings = built.siteSpec.settings as { theme: { overrides?: Parameters<typeof applyOverrides>[1] } }
    return { files, contrastProblems: checkContrast(applyOverrides(built.theme.tokens, settings.theme.overrides)) }
  }

  const html = (files: Files, file: string) => {
    const content = files[file]?.content
    if (content === undefined) throw new Error(`the published site has no ${file}`)
    return String(content)
  }
  const plain = (s: string) =>
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const main = (files: Files, file: string) => /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html(files, file))?.[1] ?? ''
  const links = (part: string) =>
    [...part.matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: String(m[1]), text: plain(String(m[2])) }))
  /** What a buyer does: find the statement in the footer of `from` and open it. Returns the file the link leads to. */
  const followFooter = (files: Files, from: string, lang: Lang) => {
    const footer = /<footer class="site-footer"[\s\S]*?<\/footer>/.exec(html(files, from))?.[0] ?? ''
    const found = links(footer).filter((l) => LANGS[lang].name.test(l.text))
    expect(
      found.map((l) => l.text),
      `${from}: one accessibility link in the footer`,
    ).toHaveLength(1)
    const file = `${String(found[0]?.href).replace(/^\/|\/$/g, '')}/index.html`
    expect(Object.keys(files), `${from}: the footer link leads to a published page`).toContain(file)
    return file
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('is linked from the footer and speaks for this merchant only, with a contact route', async () => {
    const alpha = await onboard('alpha')
    const beta = await onboard('beta')
    const setEmail = (s: AdminSession, value: string, shown: boolean) =>
      asPlatform('INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, $2::jsonb)', [s.tenantId, JSON.stringify({ email: { value, public: shown } })])
    await setEmail(alpha, 'sales@alpha.test', true)
    await setEmail(beta, 'private@beta.test', false)

    const a = (await publish(alpha)).files
    const file = followFooter(a, 'index.html', 'en')
    for (const from of ['contact/index.html', 'privacy/index.html', 'company/index.html', file]) expect(followFooter(a, from, 'en')).toBe(file)
    const aMain = main(a, file)
    expect(html(a, file)).toMatch(/<title>[^<]*accessibility/i)
    expect(aMain.match(/<h1\b/g), 'one main heading').toHaveLength(1)
    expect(plain(aMain)).toContain('alpha Lighting Ltd')
    expect(plain(aMain)).toContain('sales@alpha.test')
    expect(links(aMain).map((l) => l.href)).toContain('/contact')
    expect(aMain).not.toContain('beta')

    const b = (await publish(beta)).files
    const bMain = main(b, followFooter(b, 'index.html', 'en'))
    expect(plain(bMain)).toContain('beta Lighting Ltd')
    expect(links(bMain).map((l) => l.href)).toContain('/contact')
    expect(bMain, 'an e-mail the merchant keeps private stays private').not.toContain('private@beta.test')
    expect(bMain).not.toContain('alpha')
  }, 60_000)

  it('exists in every site language, each in its own words and with links in that language', async () => {
    const gamma = await workspace('gamma')
    await asPlatform(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN','zh-TW'])`, [gamma.tenantId])
    const { files } = await publish(gamma)
    const text = {} as Record<Lang, string>
    for (const lang of Object.keys(LANGS) as Lang[]) {
      const { prefix, name } = LANGS[lang]
      const file = followFooter(files, `${prefix}index.html`, lang)
      expect(file.startsWith(prefix), `${lang}: stays in the language`).toBe(true)
      const body = main(files, file)
      text[lang] = plain(body)
      expect(text[lang]).toMatch(name)
      expect(text[lang]).toMatch(/gamma Lighting Ltd|gamma照明/)
      expect(links(body).map((l) => l.href)).toContain(`/${prefix}contact`)
      expect(conformanceClaims(text[lang]), `${lang}: no conformance claim`).toEqual([])
    }
    expect(text.en).not.toMatch(/[\u4e00-\u9fff]{4,}/)
    expect(text['zh-TW']).not.toMatch(/[无碍网对页们题过这]/)
    expect(text['zh-CN']).not.toMatch(/[無礙網對頁們題過這]/)
  }, 60_000)

  it('follows the theme: it speaks of contrast only while the colours in use pass the platform check', async () => {
    const delta = await onboard('delta')
    const good = await publish(delta)
    expect(good.contrastProblems).toEqual([])
    const before = plain(main(good.files, followFooter(good.files, 'index.html', 'en')))
    expect(before).toMatch(LANGS.en.contrast)

    // Colours kept from an earlier theme can fall below 4.5:1 on the one in use.
    await asPlatform(
      `UPDATE site SET settings = jsonb_set(settings, '{theme,overrides}', '{"color":{"background":"#808080","textMuted":"#8a8a8a"}}') WHERE tenant_id = $1`,
      [delta.tenantId],
    )
    const poor = await publish(delta)
    expect(poor.contrastProblems.map((p) => p.pair)).toContain('textMuted/background')
    const after = plain(main(poor.files, followFooter(poor.files, 'index.html', 'en')))
    expect(after).toContain('delta Lighting Ltd')
    expect(after).not.toMatch(/4\.5|(?:enough|sufficient|good|strong|high|readable|checked)[^.]*contrast|contrast[^.]*(?:meets?|pass|reach|at least|checked)/i)
  }, 60_000)

  it('claims no conformance, and each feature it names is on the published pages', async () => {
    const { files } = await publish(await onboard('epsilon'))
    const text = plain(main(files, followFooter(files, 'index.html', 'en')))
    expect(conformanceClaims(text)).toEqual([])
    const home = html(files, 'index.html')
    const css = Object.entries(files)
      .filter(([name]) => name.endsWith('.css'))
      .map(([, f]) => String(f.content))
      .join('\n')
    if (/skip (?:link|to|navigation)/i.test(text)) expect(home).toMatch(/<a\b[^>]*href="#main-content"/)
    if (/reduced? motion|motion|animation/i.test(text)) expect(css).toContain('prefers-reduced-motion')
    if (/focus/i.test(text)) expect(css).toContain(':focus-visible')
    if (/screen reader/i.test(text)) expect(text).not.toMatch(/tested with[^.]*screen reader/i)
  }, 60_000)

  it.each(['LEGAL', 'CUSTOM'] as const)(
    'keeps a %s page the merchant already wrote at that address and links to it',
    async (pageType) => {
      const session = await onboard(`own-${pageType.toLowerCase()}`)
      const own: PageData = {
        root: { props: { title: 'Accessibility at our showroom' } },
        content: [
          {
            type: 'RichText',
            props: {
              id: 'own-body',
              _v: 1,
              width: 'normal',
              content: { blocks: [{ type: 'p', children: [{ text: 'Call the front desk and we will help you.' }] }] },
            },
          },
        ],
      } as PageData
      await createSitePage(db, session, { route: '/accessibility', pageType, locale: 'en', title: '', templatePage: own })
      const { files } = await publish(session)
      expect(followFooter(files, 'index.html', 'en')).toBe('accessibility/index.html')
      expect(plain(main(files, 'accessibility/index.html'))).toContain('Call the front desk and we will help you.')
      expect(Object.keys(files).filter((f) => /accessibility/.test(f) && f.endsWith('.html'))).toEqual(['accessibility/index.html'])
    },
    60_000,
  )
})
