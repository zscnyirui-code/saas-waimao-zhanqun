// A shop that has signed up and let the setup wizard make its draft has starter sections nobody wrote: the company's name as
// an opening, a product list, a form. A demo brings its own, so none of those may be left over beside it, least of all a second
// opening at the foot of the home page. What the owner has touched stays. Real handlers, migrations and database roles.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { type BuiltinDemo, buildPage, DEMO_IDS, type DemoLocale, flat, loadDemos } from '../../renderer/tests/w2-demos-rules.ts'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn(), cookie: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: env.cookie, get: () => undefined }) }))

import { POST as generate } from '@/app/api/onboarding/generate/route'
import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

type Section = PageData['content'][number]
type Shop = { tenantId: string; userId: string; siteId: string; name: string }
type StoredPage = { route: string; doc: { locales: Record<string, PageData> } }

const ORIGIN = 'https://admin.neutral-host.test'
const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const satisfies readonly DemoLocale[]
/** Their home page opens inside a grid, so no opening of the shop's can take its place */
const HERO_IN_GRID = [1, 5, 6, 7, 11, 14, 17, 19].map((n) => `demo${n}`)
const FORMS = ['InquiryForm', 'ContactForm', 'Consult', 'InquiryCart']

describe('the starter sections of sign-up and of the wizard', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let shops = 0
  let demos: readonly BuiltinDemo[]

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
    handler(new Request(`${ORIGIN}/api`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))

  async function signUp(): Promise<Shop> {
    shops += 1
    const slug = `starter-${shops}`
    const email = `owner@${slug}.test`
    const { challengeId, devCode } = await (await post(emailCode, { email })).json()
    const name = `Maple Works ${shops}`
    const res = await post(complete, {
      email,
      challengeId,
      code: devCode,
      workspaceName: name,
      workspaceSlug: slug,
      acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
    })
    expect(res.status, await res.clone().text()).toBe(200)
    const { tenantId } = await res.json()
    const [row] = await sql<{ user_id: string; site_id: string }>(
      'SELECT m.user_id, s.id AS site_id FROM membership m JOIN site s ON s.tenant_id = m.tenant_id WHERE m.tenant_id = $1',
      [tenantId],
    )
    return { tenantId, userId: String(row?.user_id), siteId: String(row?.site_id), name }
  }
  /** Signed up, three languages chosen, draft made by the wizard */
  async function newShop(): Promise<Shop> {
    const shop = await signUp()
    await sql('UPDATE site SET locales = $2 WHERE tenant_id = $1', [shop.tenantId, [...LOCALES]])
    env.session = { tenantId: shop.tenantId, userId: shop.userId }
    const res = await post(generate, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    expect(res.status, await res.clone().text()).toBe(201)
    return shop
  }
  const choose = async (shop: Shop, themeId: string) =>
    saveSiteTemplate(db, shop, shop.siteId, {
      themeId,
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
      baseUpdatedAt: (await loadTemplateSnapshot(db, shop)).updatedAt,
    })
  const pagesOf = (shop: Shop) => sql<StoredPage>('SELECT route, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId])
  const contentOf = (pages: readonly StoredPage[], route: string, locale: string): Section[] =>
    pages.find((p) => p.route === route)?.doc.locales[locale]?.content ?? []
  const idsOf = (content: readonly Section[]) => flat(content).map((b) => String(b.props.id))
  const heroes = (content: readonly Section[]) => flat(content).filter((b) => b.type === 'Hero')
  /** Gives the starter opening other settings in every language, as the editor stores them */
  async function touchHero(shop: Shop, change: (locale: string) => Record<string, unknown>) {
    const [page] = (await pagesOf(shop)).filter((p) => p.route === '/')
    if (!page) throw new Error('no home page')
    let touched = 0
    for (const locale of LOCALES) {
      for (const block of page.doc.locales[locale]?.content ?? []) {
        if (block.type !== 'Hero') continue
        Object.assign(block.props, change(locale))
        touched += 1
      }
    }
    expect(touched).toBe(LOCALES.length)
    await sql("UPDATE page SET draft_version = draft_version + 1, draft_data = $2::jsonb WHERE tenant_id = $1 AND route = '/'", [
      shop.tenantId,
      JSON.stringify(page.doc),
    ])
  }

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
    await sql(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
      SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`)
    ;({ demos } = await loadDemos())
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  const homeOf = (id: string, locale: DemoLocale) => {
    const demo = demos.find((d) => d.id === id)
    if (!demo) throw new Error(`no ${id}`)
    return buildPage(demo, 'home', locale).content
  }

  it('the demos named here are the ones that open inside a grid (guard)', () => {
    expect(DEMO_IDS.filter((id) => heroes(homeOf(id, 'en')).length > 0 && !homeOf(id, 'en').some((b) => b.type === 'Hero'))).toEqual(HERO_IN_GRID)
  })

  it.each(DEMO_IDS)('leave nothing behind when the shop takes %s, in any language', async (id) => {
    const shop = await newShop()
    const before = await pagesOf(shop)
    await choose(shop, id)
    const after = await pagesOf(shop)
    for (const locale of LOCALES) {
      const home = contentOf(after, '/', locale)
      const starterHeroes = heroes(contentOf(before, '/', locale))
      expect(starterHeroes.map((b) => (b.props as { headline?: unknown }).headline)).toEqual([shop.name])
      // the opening is the demo's, once, and nothing repeats the one of sign-up
      expect(heroes(home), `${locale} openings`).toHaveLength(heroes(homeOf(id, locale)).length)
      expect(JSON.stringify(heroes(home)), `${locale} opening`).not.toContain(shop.name)
      for (const route of ['/', '/contact']) {
        const starters = idsOf(contentOf(before, route, locale))
        expect(starters.length, `${locale} ${route}`).toBeGreaterThan(0)
        const now = contentOf(after, route, locale)
        expect(
          idsOf(now).filter((left) => starters.includes(left)),
          `${locale} ${route}`,
        ).toEqual([])
        // and buyers can still write
        expect(
          flat(now).some((b) => FORMS.includes(b.type)),
          `${locale} ${route} form`,
        ).toBe(true)
      }
    }
  })

  it('go as well when a demo is taken right after sign-up, without the wizard', async () => {
    for (const id of ['demo1', 'demo3']) {
      const shop = await signUp()
      await choose(shop, id)
      const home = contentOf(await pagesOf(shop), '/', 'en')
      expect(heroes(home), id).toHaveLength(heroes(homeOf(id, 'en')).length)
      expect(JSON.stringify(heroes(home)), id).not.toContain(shop.name)
    }
  })

  const look = FULL_BLOCK_REGISTRY.get('Hero')?.variants?.at(-1)
  const TOUCHED: Readonly<Record<string, (locale: string) => Record<string, unknown>>> = {
    'written by the owner': (locale) => ({ headline: `Lamps by Aunt Mei (${locale})` }),
    'given a subtitle': () => ({ subheadline: 'Since 1998' }),
    'aligned another way': () => ({ align: 'center' }),
    'given another look': () => ({ _variant: look }),
    hidden: () => ({ hidden: true }),
  }
  it.each(Object.keys(TOUCHED).flatMap((what) => ['demo1', 'demo3', 'demo14'].map((id) => [what, id] as const)))(
    'an opening %s stays when the shop takes %s (guard)',
    async (what, id) => {
      const shop = await newShop()
      await touchHero(shop, TOUCHED[what] as (locale: string) => Record<string, unknown>)
      const before = await pagesOf(shop)
      await choose(shop, id)
      const after = await pagesOf(shop)
      // the look is what a design may change; the rest is the owner's
      const own = (b: Section | undefined) => {
        const { _variant, look: _look, ...rest } = (b?.props ?? {}) as Record<string, unknown>
        return rest
      }
      for (const locale of LOCALES) {
        const mine = heroes(contentOf(before, '/', locale))[0]
        const kept = flat(contentOf(after, '/', locale)).filter((b) => b.props.id === mine?.props.id)
        expect(kept, locale).toHaveLength(1)
        expect(own(kept[0]), locale).toEqual(own(mine))
      }
    },
  )
})
