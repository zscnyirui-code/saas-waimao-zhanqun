// Setting up a site in a demo of the shop's trade: one request writes the legal pages, the menu and the demo's own pages,
// and a request that failed half way says so and can be sent again. Real handler, migrations and database roles.
import { getBuiltinDemo } from '@platform/renderer/builtin-demos'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { buildPage, DEMO_ROUTES, flat } from '../../renderer/tests/w2-demos-rules.ts'
import { contentOf, demosOf, onPlatform, type Section, type Shop, TEN } from './w2-industry-kit'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))

import { POST } from '@/app/api/onboarding/generate/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { starterHomePage } from '@/server/onboarding-generate'

const ORIGIN = 'https://admin.neutral-host.test'
const request = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const STYLE = { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' }

describe('a site set up in a demo', () => {
  let tdb: TestDb
  const { sql, ensurePacks, openShop, addMember, pagesOf, settingsOf } = onPlatform(() => tdb)
  const as = (who: { tenantId: string; userId: string }) => {
    env.session = { tenantId: who.tenantId, userId: who.userId }
  }
  const generate = (shop: Shop, extra: object = {}) => {
    as(shop)
    return POST(request('/api/onboarding/generate', { ...STYLE, ...extra }))
  }
  /** As sign-up leaves it: a home page with the company's name, and nothing else */
  async function newShop(slug: string, pack: string, locales = ['en']) {
    const shop = await openShop(slug, pack, { locales })
    await sql(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, '/', 'HOME', 'DRAFT', $3::jsonb, 1)`,
      [shop.tenantId, shop.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: starterHomePage(`${slug} Co`) } })],
    )
    as(shop)
    expect((await saveWizard(request('/api/onboarding/wizard', { theme: 'technical' }))).status).toBe(200)
    return shop
  }
  const themeOf = async (shop: Shop) => ((await settingsOf(shop.tenantId))?.theme as { id?: string } | undefined)?.id
  const stepsOf = async (shop: Shop) =>
    (await sql<{ steps: string[] }>('SELECT completed_steps AS steps FROM onboarding_session WHERE tenant_id = $1', [shop.tenantId]))[0]?.steps ?? []
  const kinds = (content: readonly Section[]) => content.map((b) => b.type)
  /** A shop keeps one form of its own where the design brings another: which form it is does not matter here */
  const FORMS = ['InquiryForm', 'ContactForm', 'Consult', 'InquiryCart']
  const design = (content: readonly Section[]) => kinds(content).filter((type) => !FORMS.includes(type))

  async function expectDemoSite(shop: Shop, demoId: string) {
    const demo = getBuiltinDemo(demoId)
    if (!demo) throw new Error(`no ${demoId}`)
    expect(await themeOf(shop), demoId).toBe(demoId)
    const pages = await pagesOf(shop.tenantId)
    for (const { kind } of demo.pages) {
      const stored = contentOf(pages, DEMO_ROUTES[kind])
      const wanted = buildPage(demo, kind, 'en').content
      // every section of the design in its order; what the shop already had on an inner page may stand between them
      let at = -1
      for (const type of design(wanted)) {
        at = design(stored).indexOf(type, at + 1)
        expect(at, `${demoId} ${kind}: ${type} in ${kinds(stored).join(', ')}`).toBeGreaterThan(-1)
      }
      const asks = (content: readonly Section[]) => flat(content).some((b) => FORMS.includes(b.type))
      if (asks(wanted)) expect(asks(stored), `${demoId} ${kind}: a form`).toBe(true)
      // nobody has touched the home page of sign-up, so nothing of it is left over beside the design
      if (kind === 'home') expect(design(stored), `${demoId} home`).toEqual(design(wanted))
    }
    const settings = (await settingsOf(shop.tenantId)) as {
      header: { nav: { link: { pageId: string } }[] }
      footer: { legal: { privacyPageId: string; termsPageId: string } }
    }
    const routeOf = (id: string) => pages.find((p) => p.id === id)?.route
    expect(settings.header.nav.map((n) => routeOf(n.link.pageId))).toEqual(['/', '/company', '/contact'])
    expect([routeOf(settings.footer.legal.privacyPageId), routeOf(settings.footer.legal.termsPageId)]).toEqual(['/privacy', '/terms'])
    for (const route of ['/privacy', '/terms']) expect(contentOf(pages, route).length, route).toBeGreaterThan(0)
  }

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await ensurePacks()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(TEN.flatMap((trade) => demosOf(trade).map((id) => [trade, id] as const)))(
    'a new %s shop gets theme, home and inner pages of %s beside its menu and legal pages, and can be published',
    async (trade, demoId) => {
      const shop = await newShop(`new-${demoId}`, trade)
      const res = await generate(shop, { demoId })
      expect(res.status, await res.clone().text()).toBe(201)
      expect(await res.json()).toMatchObject({ mode: 'template_fallback', pages: ['home', 'company', 'contact'] })
      await expectDemoSite(shop, demoId)
      expect(await stepsOf(shop)).toEqual(expect.arrayContaining(['STYLE', 'PREVIEW']))
      const built = await assembleMerchantSiteSpecFromDb({ db: await env.getDb(), session: shop as never, siteId: shop.siteId, activeLocale: 'en' })
      expect(built.theme.id).toBe(demoId)
    },
  )

  it('writes the demo in every language of the site', async () => {
    const shop = await newShop('two-tongues', 'furniture', ['en', 'zh-CN'])
    const demoId = demosOf('furniture')[0] as string
    expect((await generate(shop, { demoId })).status).toBe(201)
    await expectDemoSite(shop, demoId)
    const pages = await pagesOf(shop.tenantId)
    for (const route of Object.values(DEMO_ROUTES)) expect(kinds(contentOf(pages, route, 'zh-CN')), route).toEqual(kinds(contentOf(pages, route)))
    expect(JSON.stringify(contentOf(pages, '/factory', 'zh-CN'))).toMatch(/\p{Script=Han}/u)
  })

  it('a second run changes nothing and adds nothing', async () => {
    const shop = await newShop('twice', 'furniture')
    const demoId = demosOf('furniture')[1] as string
    expect((await generate(shop, { demoId })).status).toBe(201)
    const [pages, settings] = [await pagesOf(shop.tenantId), await settingsOf(shop.tenantId)]
    expect(pages.length).toBeGreaterThan(8)
    for (let n = 0; n < 2; n++) expect((await generate(shop, { demoId })).status).toBe(201)
    const again = await pagesOf(shop.tenantId)
    expect(again.map((p) => [p.id, p.route, p.doc])).toEqual(pages.map((p) => [p.id, p.route, p.doc]))
    expect(await settingsOf(shop.tenantId)).toEqual(settings)
    expect(
      await sql("SELECT step FROM onboarding_event WHERE tenant_id = $1 AND event = 'STEP_COMPLETED' AND step IN ('STYLE', 'PREVIEW') ORDER BY step", [
        shop.tenantId,
      ]),
    ).toEqual([{ step: 'PREVIEW' }, { step: 'STYLE' }])
  })

  it('what the merchant wrote stays word for word, with the same demo and with the other one', async () => {
    const shop = await newShop('writer', 'furniture')
    const [first, second] = demosOf('furniture') as [string, string]
    expect((await generate(shop, { demoId: first })).status).toBe(201)
    const mine: Record<string, string> = { '/': 'Chairs by Aunt Mei', '/factory': 'Our three workshops', '/company': 'Since 1998 in Muar' }
    for (const [route, text] of Object.entries(mine)) {
      const block = {
        type: 'Heading',
        props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('Heading')?.defaults ?? {}), id: `mine-${route.slice(1) || 'home'}`, _v: 1, text },
      }
      await sql(
        `UPDATE page SET draft_version = draft_version + 1,
                draft_data = jsonb_set(jsonb_set(draft_data, '{locales,en,content}', $3::jsonb || (draft_data #> '{locales,en,content}')), '{locales,en,root,props,title}', $4::jsonb)
          WHERE tenant_id = $1 AND route = $2`,
        [shop.tenantId, route, JSON.stringify([block]), JSON.stringify(`Title ${text}`)],
      )
    }
    for (const demoId of [first, second]) {
      expect((await generate(shop, { demoId })).status, demoId).toBe(201)
      const pages = await pagesOf(shop.tenantId)
      for (const [route, text] of Object.entries(mine)) {
        const own = flat(contentOf(pages, route)).filter((b) => b.props.id === `mine-${route.slice(1) || 'home'}`)
        expect(
          own.map((b) => (b.props as { text?: string }).text),
          `${demoId} ${route}`,
        ).toEqual([text])
        expect(pages.find((p) => p.route === route)?.doc.locales.en?.root.props.title, `${demoId} ${route}`).toBe(`Title ${text}`)
      }
      expect(await themeOf(shop)).toBe(demoId)
    }
  })

  it('a second part that fails is an error, does not count as done, and the same request finishes it', async () => {
    const shop = await newShop('broken', 'furniture')
    const demoId = demosOf('furniture')[0] as string
    // the last thing the demo's own save writes
    await tdb.admin.exec(`
      CREATE FUNCTION w2_industry_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full' USING ERRCODE = '53100'; END $$;
      CREATE TRIGGER w2_industry_fail BEFORE INSERT ON audit_log FOR EACH ROW WHEN (NEW.action = 'site.template_switched') EXECUTE FUNCTION w2_industry_fail();`)
    let failed: Response
    try {
      failed = await generate(shop, { demoId })
    } finally {
      await tdb.admin.exec('DROP TRIGGER w2_industry_fail ON audit_log; DROP FUNCTION w2_industry_fail();')
    }
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect((await failed.json()).code).toEqual(expect.any(String))
    expect(await themeOf(shop)).not.toBe(demoId)
    // the wizard would otherwise say that the draft is ready
    expect(await stepsOf(shop)).not.toContain('PREVIEW')

    expect((await generate(shop, { demoId })).status).toBe(201)
    await expectDemoSite(shop, demoId)
    expect(await stepsOf(shop)).toContain('PREVIEW')
  })

  it.each([['demo99'], ['constructor'], ['__proto__'], ['lighting-studio'], [''], [3], [{ id: 'demo3' }]].map(([demoId], n) => ({ demoId, n })))(
    'refuses $demoId as a demo and writes nothing (guard)',
    async ({ demoId, n }) => {
      const shop = await openShop(`bad-demo-${n}`, 'furniture')
      const res = await generate(shop, { demoId })
      expect([res.status, (await res.json()).code]).toEqual([400, 'invalid_input'])
      expect(await pagesOf(shop.tenantId)).toEqual([])
      expect(await settingsOf(shop.tenantId)).toBeNull()
    },
  )

  it('without a demo the request does what it did: five pages in the chosen style (guard)', async () => {
    const shop = await newShop('no-demo', 'lighting')
    expect((await generate(shop)).status).toBe(201)
    expect((await pagesOf(shop.tenantId)).map((p) => p.route)).toEqual(['/', '/company', '/contact', '/privacy', '/terms'])
    expect(await themeOf(shop)).toBe('lighting-industrial')
  })

  it('needs the right to edit pages and touches no other workspace', async () => {
    const [shop, other] = [await newShop('mine', 'furniture'), await newShop('theirs', 'furniture')]
    const before = [await pagesOf(other.tenantId), await settingsOf(other.tenantId)]
    const demoId = demosOf('furniture')[0] as string
    const sales = await addMember(shop.tenantId, 'SALES')
    expect((await generate({ ...shop, userId: sales }, { demoId })).status).toBe(403)
    expect((await generate({ ...shop, userId: other.userId }, { demoId })).status).toBe(403)
    expect(await settingsOf(shop.tenantId)).toBeNull()
    expect((await generate(shop, { demoId })).status).toBe(201)
    expect([await pagesOf(other.tenantId), await settingsOf(other.tenantId)]).toEqual(before)
  })
})
