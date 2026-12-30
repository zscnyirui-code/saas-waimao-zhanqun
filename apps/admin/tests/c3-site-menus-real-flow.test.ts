// The header and footer menus a merchant saves in the editor are the ones the built site shows, on every page and in every
// language, and nothing is written when a save is refused. Real migrations, `admin` entry, real assembly and compiler.
import type { SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildOnLiveRelease } from '@/server/campaign-release'
import { type AssembledMerchantSitePayload, assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import type { AdminSession } from '@/server/session'
import { type FooterColumns, type HeaderMenu, loadSiteMenus, type SaveMenusInput, type SiteMenus, saveSiteMenus } from '@/server/site-menus'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'
import { loadSiteTranslation, saveOwnTexts, setSecondLocale } from '@/server/site-translation'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Workspace = { session: AdminSession; siteId: string }

describe('site menus: saved in the editor, shown by the build', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const join = async (slug: string, role: string): Promise<AdminSession> => {
    const email = `${slug}-${role.toLowerCase()}@x.test`
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
    const [session] = await asPlatform<AdminSession>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, email, role],
    )
    return session as AdminSession
  }
  const workspace = async (slug: string): Promise<Workspace> => {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug],
    )
    const session = await join(slug, 'OWNER')
    await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [session.tenantId])
    return { session, siteId: String(site?.id) }
  }
  const addPage = async (w: Workspace, route: string, title: string, type = 'CUSTOM'): Promise<string> => {
    const form = { id: 'ask', _v: 1, title, extraFields: ['company'], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' }
    const document = { schemaVersion: 1, locales: { en: { root: { props: { title } }, content: [{ type: 'InquiryForm', props: form }] } } }
    const [row] = await asPlatform<{ id: string }>(
      'INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, $3, $4, $5::jsonb, 1) RETURNING id',
      [w.session.tenantId, w.siteId, route, type, JSON.stringify(document)],
    )
    return String(row?.id)
  }
  const removePage = (w: Workspace, route: string) => asPlatform('DELETE FROM page WHERE tenant_id = $1 AND route = $2', [w.session.tenantId, route])
  const addProduct = (w: Workspace) =>
    asPlatform("INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'high-bay', 'High Bay', 'ACTIVE')", [w.session.tenantId])

  const load = async (w: Workspace, session = w.session): Promise<SiteMenus> => {
    const menus = await loadSiteMenus(db, session)
    if (!menus) throw new Error('no menus')
    return menus
  }
  const pageId = (menus: SiteMenus, route: string): string => {
    const found = menus.pages.find((page) => page.route === route)
    if (!found) throw new Error(`${route} is not offered`)
    return found.id
  }
  const to = (id: string) => ({ kind: 'page' as const, pageId: id })
  const save = async (w: Workspace, header: HeaderMenu, footer: FooterColumns = []) =>
    expect(await saveSiteMenus(db, w.session, { siteId: w.siteId, revision: (await load(w)).revision, header, footer })).toMatchObject({ ok: true })
  /** What a refused save must leave alone: the site row and the record of menu changes */
  const stored = async (w: Workspace) => {
    const [site] = await asPlatform<{ settings: Record<string, unknown>; stamp: string }>(
      'SELECT settings, updated_at::text AS stamp FROM site WHERE id = $1',
      [w.siteId],
    )
    const audit = await asPlatform<{ actor_id: string }>("SELECT actor_id FROM audit_log WHERE tenant_id = $1 AND action = 'site.menus_updated'", [
      w.session.tenantId,
    ])
    return { settings: site?.settings ?? {}, stamp: site?.stamp, audit }
  }

  const assemble = (w: Workspace, options: Partial<Parameters<typeof assembleMerchantSiteSpecFromDb>[0]> = {}) =>
    assembleMerchantSiteSpecFromDb({ db, session: w.session, siteId: w.siteId, activeLocale: 'en', ...options })
  const linksIn = (html: string) => [...html.matchAll(/<li><a href="([^"]*)"[^>]*>([^<]*)<\/a><\/li>/g)].map((m) => `${m[2]} ${m[1]}`)
  /** The menu and footer columns of a build, the same on every page of one language */
  const built = async (w: Workspace, locale: SiteLocale = 'en') => {
    const assembled = await assemble(w)
    const artifact = compileStaticSiteRelease(
      {
        tenantId: w.session.tenantId,
        releaseId: '00000000-0000-4000-8000-000000000001',
        baseUrl: 'https://shop.example.test',
        trustLevel: assembled.trustLevel,
        servingState: assembled.servingState,
        today: '2026-01-01',
        site: assembled.siteSpec,
        theme: assembled.theme,
        confirmedFacts: new Map(),
        assets: assembled.assets,
        buyerPages: assembled.buyerPages,
        inquiryForm: assembled.inquiryForm,
      },
      FULL_BLOCK_REGISTRY,
    )
    const files = Object.entries(artifact.files as Record<string, { content: unknown }>)
    const pages = files.flatMap(([path, file]) => {
      const inLocale = locale === 'en' ? !/^[a-z]{2}(-[A-Z]{2})?\//.test(path) : path.startsWith(`${locale}/`)
      const html = String(file.content)
      // pages publishing makes from company details (their list is bt-nav-list) have a footer of their own
      const nav = /<ul class="nav-list">([\s\S]*?)<\/ul>/.exec(html)?.[1]
      if (!path.endsWith('.html') || !inLocale || nav === undefined) return []
      const columns = [...html.matchAll(/<div class="footer-col"><h2>([^<]*)<\/h2><ul>([\s\S]*?)<\/ul>/g)]
      return [{ path, header: linksIn(nav), footer: columns.map((m) => [m[1], ...linksIn(String(m[2]))]) }]
    })
    const [first] = pages
    if (!first) throw new Error('nothing built')
    expect(pages.length).toBeGreaterThan(5)
    for (const page of pages) expect(page, page.path).toEqual({ ...first, path: page.path })
    return { header: first.header, footer: first.footer }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('opens with the menu buyers get, and the product list even before the first product', async () => {
    const w = await workspace('first-open')
    const menus = await load(w)
    expect(menus).toMatchObject({ siteId: w.siteId, canEdit: true, defaultLocale: 'en', locales: ['en'], footer: [] })
    expect(menus.header.map((item) => item.label.en)).toEqual(['Home', 'Products', 'Company', 'Contact'])
    expect(menus.header[1]?.link).toEqual(to(pageId(menus, '/products')))
    expect((await built(w)).header).toEqual(['Home /', 'Company /company', 'Contact /contact'])
  }, 60_000)

  it('opens with the menu buyers get before the pages publishing adds after it', async () => {
    const w = await workspace('own-pages')
    await addProduct(w)
    await addPage(w, '/resources', 'Reading room')
    await addPage(w, '/factory', 'Our works')
    await addPage(w, '/oem', 'Made for you')
    const menus = await load(w)
    const route = new Map(menus.pages.map((page) => [page.id, page.route]))
    const shown = menus.header.map((item) => `${item.label.en} ${item.link?.kind === 'page' ? route.get(item.link.pageId) : ''}`)
    expect(shown).toEqual(['Home /', 'Products /products', 'Company /company', 'Contact /contact'])
    expect((await built(w)).header).toEqual([...shown, 'Factory /factory', 'Made for you /oem', 'Reading room /resources'])
  }, 60_000)

  it('builds the saved links and columns on every page, and does not put the removed product list back', async () => {
    const w = await workspace('saved')
    await addProduct(w)
    for (const [route, title] of [
      ['/factory', 'Our works'],
      ['/certifications', 'Certificates'],
      ['/oem', 'Made for you'],
      ['/resources', 'Reading room'],
    ] as const)
      await addPage(w, route, title)
    const story = await addPage(w, '/story', 'Story')
    const before = (await built(w)).header
    for (const href of ['/products', '/factory', '/certifications', '/oem', '/resources']) expect(before.some((link) => link.endsWith(` ${href}`))).toBe(true)

    const menus = await load(w)
    await save(
      w,
      [
        { label: { en: 'Talk to us' }, link: to(pageId(menus, '/contact')) },
        { label: { en: 'Shop' }, link: { kind: 'url', href: 'https://shop.example.com/lamps', newTab: true } },
        { label: { en: 'Start' }, link: to(pageId(menus, '/')) },
      ],
      [
        {
          title: { en: 'About us' },
          links: [
            { label: { en: 'Our story' }, link: to(story) },
            { label: { en: 'The factory' }, link: to(pageId(menus, '/factory')) },
          ],
        },
        { title: { en: 'Write' }, links: [{ label: { en: 'Email' }, link: { kind: 'url', href: 'mailto:hello@example.com' } }] },
      ],
    )
    expect(await built(w)).toEqual({
      header: [
        'Talk to us /contact',
        'Shop https://shop.example.com/lamps',
        'Start /',
        // publishing itself keeps these reachable (generatedNavEntries); the panel says so
        'Factory /factory',
        'Certificates /certifications',
        'Made for you /oem',
        'Reading room /resources',
      ],
      footer: [
        ['About us', 'Our story /story', 'The factory /factory'],
        ['Write', 'Email mailto:hello@example.com'],
      ],
    })
    const reopened = await load(w)
    expect(reopened.header.map((item) => item.label.en)).toEqual(['Talk to us', 'Shop', 'Start'])
    expect(reopened.footer.map((column) => column.title.en)).toEqual(['About us', 'Write'])
  }, 60_000)

  it('leaves out links to deleted pages, and a column with none left', async () => {
    const w = await workspace('deleted')
    const story = await addPage(w, '/story', 'Story')
    const home = pageId(await load(w), '/')
    await save(
      w,
      [
        { label: { en: 'Home' }, link: to(home) },
        { label: { en: 'Story' }, link: to(story) },
      ],
      [
        { title: { en: 'Only story' }, links: [{ label: { en: 'Story' }, link: to(story) }] },
        {
          title: { en: 'Both' },
          links: [
            { label: { en: 'Story' }, link: to(story) },
            { label: { en: 'Start' }, link: to(home) },
          ],
        },
      ],
    )
    expect((await built(w)).footer).toHaveLength(2)
    await removePage(w, '/story')
    expect(await built(w)).toEqual({ header: ['Home /'], footer: [['Both', 'Start /']] })

    // the menu can still be saved with the dead link in it
    const menus = await load(w)
    await save(w, menus.header, menus.footer)
  }, 60_000)

  it('keeps links to the generated product list and contact page working once the merchant makes their own', async () => {
    const w = await workspace('replaced')
    await removePage(w, '/contact')
    const menus = await load(w)
    const [products, contact] = [to(pageId(menus, '/products')), to(pageId(menus, '/contact'))]
    await save(
      w,
      [
        { label: { en: 'Home' }, link: to(pageId(menus, '/')) },
        { label: { en: 'Lamps' }, link: products },
        { label: { en: 'Ask' }, link: contact },
      ],
      [
        {
          title: { en: 'Buy' },
          links: [
            { label: { en: 'All lamps' }, link: products },
            { label: { en: 'Ask us' }, link: contact },
          ],
        },
      ],
    )
    expect(await built(w)).toEqual({ header: ['Home /', 'Ask /contact'], footer: [['Buy', 'Ask us /contact']] })
    await addProduct(w)
    const all = { header: ['Home /', 'Lamps /products', 'Ask /contact'], footer: [['Buy', 'All lamps /products', 'Ask us /contact']] }
    expect(await built(w)).toEqual(all)

    await addPage(w, '/products', 'Our lamps')
    await addPage(w, '/contact', 'Get in touch', 'CONTACT')
    expect(await built(w)).toEqual(all)

    // reopened, the links still name pages the merchant can see in the list, not "page no longer available"
    const reopened = await load(w)
    const offered = new Map(reopened.pages.map((page) => [page.id, page.route]))
    expect(reopened.header.map((item) => (item.link?.kind === 'page' ? offered.get(item.link.pageId) : null))).toEqual(['/', '/products', '/contact'])
  }, 60_000)

  it('refuses a stale save, but not because another site setting changed', async () => {
    const w = await workspace('conflict')
    const opened = await load(w)
    const theme = await loadSiteTheme(db, w.session, w.siteId, 'en')
    if (!theme.ok) throw new Error('no theme')
    const overrides = { font: { heading: 'noto-serif' as const } }
    expect(await saveThemeOverrides(db, w.session, { siteId: w.siteId, overrides, baseUpdatedAt: theme.updatedAt })).toMatchObject({ ok: true })
    // settings another page of the console writes
    await asPlatform(
      `UPDATE site SET settings = jsonb_set(jsonb_set(settings, '{textTranslations}', '{"ar":{"Home":"x"}}'), '{header,languageSwitcher}', 'true') WHERE id = $1`,
      [w.siteId],
    )
    const before = await stored(w)
    expect(before.audit).toEqual([])

    const input: SaveMenusInput = {
      siteId: w.siteId,
      revision: opened.revision,
      header: opened.header.slice(0, 1),
      footer: [{ title: { en: 'More' }, links: opened.header.flatMap((item) => (item.link ? [{ label: item.label, link: item.link }] : [])) }],
    }
    const first = await saveSiteMenus(db, w.session, input)
    expect(first).toMatchObject({ ok: true })
    const after = await stored(w)
    expect(after.audit).toEqual([{ actor_id: w.session.userId }])
    type Settings = { header: object; footer: object }
    const was = before.settings as Settings
    expect(after.settings).toEqual({
      ...was,
      menusSaved: true,
      header: { ...was.header, nav: input.header },
      footer: { ...was.footer, columns: input.footer },
    })
    expect(after.settings).toMatchObject({ theme: { overrides }, textTranslations: { ar: { Home: 'x' } }, inquiryFormDesigner: expect.any(Array) })

    expect(await saveSiteMenus(db, w.session, { ...input, footer: [] })).toEqual({ ok: false, reason: 'conflict' })
    expect(await stored(w)).toEqual(after)
    // the revision a save returns is good for the next one
    if (first.ok) expect(await saveSiteMenus(db, w.session, { ...input, revision: first.revision, footer: [] })).toMatchObject({ ok: true })
  }, 60_000)

  it('refuses what cannot be shown, and members and tenants without the right, writing nothing', async () => {
    const [w, other] = [await workspace('refused'), await workspace('stranger')]
    const viewer = await join('refused', 'VIEWER')
    const menus = await load(w)
    expect(await load(w, viewer)).toMatchObject({ canEdit: false, siteId: w.siteId })
    const home = to(pageId(menus, '/'))
    const foreign = to(await addPage(other, '/story', 'Story'))
    const ok: SaveMenusInput = { siteId: w.siteId, revision: menus.revision, header: [{ label: { en: 'Home' }, link: home }], footer: [] }
    const labelled = (label: Record<string, string>) => ({ header: [{ label, link: home }] })
    const address = (href: string) => ({ header: [{ label: { en: 'Go' }, link: { kind: 'url', href } }] })
    const column = (title: Record<string, string>, label: Record<string, string>) => ({ footer: [{ title, links: [{ label, link: home }] }] })
    const before = [await stored(w), await stored(other)]

    for (const [reason, change] of [
      ['invalid', { header: [] }],
      ['invalid', labelled({})],
      ['invalid', labelled({ 'zh-CN': '首页' })],
      ['invalid', labelled({ en: '   ' })],
      ['invalid', labelled({ en: 'x'.repeat(41) })],
      ['invalid', labelled({ en: '<b>Home</b>' })],
      ['invalid', address('javascript:alert(1)')],
      ['invalid', address('http://example.com/')],
      ['invalid', address('')],
      ['invalid', column({ 'zh-CN': '更多' }, { en: 'Home' })],
      ['invalid', column({ en: 'More' }, {})],
      ['page_gone', { header: [{ label: { en: 'Theirs' }, link: foreign }] }],
      ['page_gone', { footer: [{ title: { en: 'More' }, links: [{ label: { en: 'Theirs' }, link: foreign }] }] }],
      ['page_gone', { header: [{ label: { en: 'Nowhere' }, link: to('00000000-0000-4000-8000-00000000dead') }] }],
      ['no_site', { siteId: other.siteId }],
      ['no_site', { siteId: 'not-a-site' }],
    ] as const)
      expect(await saveSiteMenus(db, w.session, { ...ok, ...change }), JSON.stringify(change)).toMatchObject({ ok: false, reason })
    expect(await saveSiteMenus(db, viewer, ok)).toEqual({ ok: false, reason: 'read_only' })
    expect([await stored(w), await stored(other)]).toEqual(before)

    expect(await saveSiteMenus(db, w.session, { ...ok, ...labelled({ en: 'x'.repeat(40) }) })).toMatchObject({ ok: true })
  }, 60_000)

  it('shows each language its own texts, falls back to the default one, and offers the missing ones for translation', async () => {
    const w = await workspace('languages')
    await setSecondLocale(db, w.session, 'zh-CN')
    const menus = await load(w)
    expect(menus.locales).toEqual(['en', 'zh-CN'])
    const [home, company] = [to(pageId(menus, '/')), to(pageId(menus, '/company'))]
    await save(
      w,
      [
        { label: { en: 'Start here', 'zh-CN': '从这里开始' }, link: home },
        { label: { en: 'Who we are' }, link: company },
      ],
      [
        {
          title: { en: 'Good to know' },
          links: [
            { label: { en: 'Start page', 'zh-CN': '起始页' }, link: home },
            { label: { en: 'Our people' }, link: company },
          ],
        },
      ],
    )
    expect(await built(w)).toEqual({ header: ['Start here /', 'Who we are /company'], footer: [['Good to know', 'Start page /', 'Our people /company']] })
    expect(await built(w, 'zh-CN')).toEqual({
      header: ['从这里开始 /zh-CN', 'Who we are /zh-CN/company'],
      footer: [['Good to know', '起始页 /zh-CN', 'Our people /zh-CN/company']],
    })

    const offered = (await loadSiteTranslation(db, w.session))?.ownTexts.map((text) => text.source)
    expect(offered).toEqual(['Who we are', 'Good to know', 'Our people'])
    await saveOwnTexts(db, w.session, { 'Who we are': '关于我们', 'Good to know': '须知', 'Our people': '我们的团队' })
    expect(await built(w, 'zh-CN')).toEqual({
      header: ['从这里开始 /zh-CN', '关于我们 /zh-CN/company'],
      footer: [['须知', '起始页 /zh-CN', '我们的团队 /zh-CN/company']],
    })
    expect((await built(w)).footer[0]?.[0]).toBe('Good to know')
  }, 60_000)

  it('cuts a translation too long for a menu instead of failing the build', async () => {
    const w = await workspace('long-texts')
    await setSecondLocale(db, w.session, 'zh-CN')
    const home = to(pageId(await load(w), '/'))
    await save(w, [{ label: { en: 'Begin' }, link: home }], [{ title: { en: 'More' }, links: [{ label: { en: 'Go' }, link: home }] }])
    await saveOwnTexts(db, w.session, { More: '长'.repeat(50) })
    expect((await built(w, 'zh-CN')).footer[0]?.[0]).toBe('长'.repeat(40))
    await saveOwnTexts(db, w.session, { Begin: '长'.repeat(50) })
    expect((await built(w, 'zh-CN')).header).toEqual([`${'长'.repeat(40)} /zh-CN`])
  }, 60_000)

  it('shows the original text where a translation is not plain text', async () => {
    const w = await workspace('markup')
    await setSecondLocale(db, w.session, 'zh-CN')
    const home = to(pageId(await load(w), '/'))
    await save(w, [{ label: { en: 'Begin' }, link: home }], [{ title: { en: 'More' }, links: [{ label: { en: 'Go' }, link: home }] }])
    await saveOwnTexts(db, w.session, { More: '<b>更多</b>', Begin: '<i>开始</i>' })
    expect(await built(w, 'zh-CN')).toEqual({ header: ['Begin /zh-CN'], footer: [['More', 'Go /zh-CN']] })
  }, 60_000)

  it('a brand site or a rollback shows the menus of the release it is made from, not ones saved since', async () => {
    const w = await workspace('released')
    const home = to(pageId(await load(w), '/'))
    const rows = await asPlatform<{ id: string; locales: Partial<Record<SiteLocale, PageData>> }>(
      "SELECT id, draft_data -> 'locales' AS locales FROM page WHERE tenant_id = $1",
      [w.session.tenantId],
    )
    const publishedDocs = new Map(rows.map((page) => [page.id, page.locales]))
    const menusOf = async (publishedSettings?: unknown) => {
      const { header, footer } = (await assemble(w, { publishedDocs, publishedSettings })).siteSpec.settings
      return { header: header.nav.map((item) => item.label.en), footer: footer.columns.map((column) => column.title.en) }
    }
    const before = (await stored(w)).settings
    await save(w, [{ label: { en: 'First' }, link: home }], [{ title: { en: 'One' }, links: [{ label: { en: 'Go' }, link: home }] }])
    const first = (await stored(w)).settings
    await save(w, [{ label: { en: 'Second' }, link: home }], [{ title: { en: 'Two' }, links: [{ label: { en: 'Go' }, link: home }] }])

    expect(await menusOf(first)).toEqual({ header: ['First'], footer: ['One'] })
    // live before any menu was saved, and a release from before settings were recorded
    expect(await menusOf(before)).toEqual({ header: ['Home', 'Company', 'Contact'], footer: [] })
    expect(await menusOf()).toEqual({ header: ['Home', 'Company', 'Contact'], footer: [] })
  }, 60_000)

  it('a landing page published on the live site links only to pages that are live', async () => {
    const w = await workspace('campaign')
    await addProduct(w)
    const menus = await load(w)
    const [home, products] = [to(pageId(menus, '/')), to(pageId(menus, '/products'))]
    const lamps = { label: { en: 'Lamps' }, link: products }
    const start = { label: { en: 'Start' }, link: home }
    await save(
      w,
      [start, lamps],
      [
        { title: { en: 'Only lamps' }, links: [lamps] },
        { title: { en: 'Both' }, links: [lamps, start] },
      ],
    )
    const assembled = await assemble(w)
    expect(assembled.siteSpec.settings.footer.columns).toHaveLength(2)
    // the live release was published before the first product: its record is answered here, its file read from the target
    const rows = [[{ release_id: 'live', catalog: [], pages: [], withheld: [] }], [{ n: 0 }], []]
    const live = { asTenant: async (_: unknown, run: (tx: unknown) => unknown) => run({ query: async () => ({ rows: rows.shift() }) }) }
    const target = { siteEngine: {}, storage: { getObject: async () => ({ body: new Uint8Array(), meta: { contentType: 'text/html' } }) } }
    const release = await buildOnLiveRelease({
      db: live as unknown as Db,
      session: w.session,
      siteId: w.siteId,
      route: '/offer',
      assembled,
      target: target as never,
      locales: ['en'],
    })
    const { header, footer } = (release?.assembled as AssembledMerchantSitePayload).siteSpec.settings
    expect(header.nav.map((item) => item.label.en)).toEqual(['Start'])
    expect(footer.columns).toEqual([{ title: { en: 'Both' }, links: [start] }])
  }, 60_000)
})
