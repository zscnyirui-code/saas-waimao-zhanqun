// What the security review of the demos asked for, on the real database. A page that must take inquiries shows a form buyers can
// see after a switch, whatever the owner has hidden, and never two. The template panel gets the ten templates without the twenty
// demos being worked out; the demos are a second request behind the same doors.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'

const env = vi.hoisted(() => ({ requireSession: vi.fn(), getDb: vi.fn(), sectionsMade: 0 }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: env.requireSession, requireSession: env.requireSession }))
// the real demos, with a count of the sections made out of them
vi.mock('@platform/renderer/builtin-demos', async (original) => {
  const real = await original<typeof import('@platform/renderer/builtin-demos')>()
  const counted =
    <A extends unknown[], R>(make: (...args: A) => R) =>
    (...args: A): R => {
      env.sectionsMade += 1
      return make(...args)
    }
  return { ...real, demoSection: counted(real.demoSection), demoPageSections: counted(real.demoPageSections) }
})

import * as panelActions from '@/app/editor/template-start-action'
import { loadTemplateSnapshot, previewSiteTemplates, saveSiteTemplate } from '@/server/site-template-switch'

type Shop = { tenantId: string; userId: string; siteId: string }
type Section = PageData['content'][number]
type StoredPage = { route: string; draft_version: number; doc: { locales: Record<string, PageData> } }
type DemosAnswer = { ok: boolean; demos?: readonly { demoId: string; themeId: string; home: PageData; kept: number; addedPages: number }[] }

const DEMOS = Array.from({ length: 20 }, (_, n) => `demo${n + 1}`)
const TYPES: Record<string, string> = { '/': 'HOME', '/contact': 'CONTACT', '/factory': 'FACTORY' }
let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let shops = 0

const sql = <T>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
async function member(tenantId: string, role: string | null): Promise<string> {
  const id = randomUUID()
  await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@shop.test`, role ?? 'Stranger'])
  if (role) await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, id, role])
  return id
}
async function openShop(pages: Record<string, Section[]> = {}): Promise<Shop> {
  shops += 1
  const tenantId = randomUUID()
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, `review-shop-${shops}`],
  )
  const userId = await member(tenantId, 'OWNER')
  await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
  const [site] = await sql<{ id: string }>("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', '{en}') RETURNING id", [tenantId])
  for (const [route, content] of Object.entries(pages)) {
    const doc = { schemaVersion: 1, locales: { en: { root: { props: { title: `Mine ${route}` } }, content } } }
    await sql("INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, $3, $4, 'DRAFT', $5::jsonb, 1)", [
      tenantId,
      site?.id,
      route,
      TYPES[route],
      JSON.stringify(doc),
    ])
  }
  return { tenantId, userId, siteId: site?.id as string }
}
const section = (type: string, id: string, props: Record<string, unknown> = {}): Section =>
  ({ type, props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id, _v: 1 } }) as unknown as Section
const pagesOf = (shop: Shop) => sql<StoredPage>('SELECT route, draft_version, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId])
const contentOf = (pages: readonly StoredPage[], route: string) => pages.find((p) => p.route === route)?.doc.locales.en?.content ?? []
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

const FORMS = ['InquiryForm', 'ContactForm', 'Consult']
/** The forms a buyer sees: a hidden section takes everything inside it along */
function formsSeen(blocks: readonly Section[]): string[] {
  return blocks.flatMap((block) => {
    const props = block.props as Record<string, unknown>
    if (props.hidden === true) return []
    const inside = (FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).flatMap((slot) => (Array.isArray(props[slot]) ? (props[slot] as Section[]) : []))
    return [...(FORMS.includes(block.type) ? [String(props.id)] : []), ...formsSeen(inside)]
  })
}
const allBlocks = (blocks: readonly Section[]): Section[] =>
  blocks.flatMap((block) => [
    block,
    ...(FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).flatMap((slot) => {
      const inside = (block.props as Record<string, unknown>)[slot]
      return Array.isArray(inside) ? allBlocks(inside as Section[]) : []
    }),
  ])

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
}, 120_000)
beforeEach(() => {
  env.getDb.mockReset().mockResolvedValue(db)
  env.requireSession.mockReset().mockRejectedValue(new Error('signed out'))
  env.sectionsMade = 0
})
afterAll(async () => {
  await tdb?.close()
})

describe('a form the owner has hidden does not count as a way to write', () => {
  const HIDDEN: [string, Record<string, Section[]>][] = [
    [
      'on the page itself',
      {
        '/': [section('ContactForm', 'my-home-form', { hidden: true })],
        '/contact': [section('InquiryForm', 'my-contact-form', { hidden: true })],
      },
    ],
    [
      'in a hidden Section and a hidden Columns',
      {
        '/': [section('Section', 'my-section', { hidden: true, children: [section('ContactForm', 'my-home-form')] })],
        '/contact': [section('Columns', 'my-columns', { hidden: true, first: [section('InquiryForm', 'my-contact-form')], second: [] })],
      },
    ],
    [
      'hidden by itself in a Section and a Columns that show',
      {
        '/': [section('Section', 'my-section', { children: [section('ContactForm', 'my-home-form', { hidden: true })] })],
        '/contact': [section('Columns', 'my-columns', { first: [section('InquiryForm', 'my-contact-form', { hidden: true })], second: [] })],
      },
    ],
  ]
  describe.each(HIDDEN)('%s', (_where, mine) => {
    // the template is the yardstick: it has always done this
    it.each(['lighting-studio', 'demo1', 'demo2', 'demo9'])('%s gives the pages that take inquiries a form that shows', async (themeId) => {
      const shop = await openShop(mine)
      await choose(shop, themeId)
      const pages = await pagesOf(shop)
      for (const route of ['/', '/products/flagship', '/contact']) {
        const seen = formsSeen(contentOf(pages, route))
        expect(seen.length, `${themeId} ${route}`).toBeGreaterThanOrEqual(1)
        if (themeId.startsWith('demo')) expect(seen, `${themeId} ${route}`).toHaveLength(1)
      }
      // what the owner hid is still there and still hidden
      for (const [route, id] of [
        ['/', 'my-home-form'],
        ['/contact', 'my-contact-form'],
      ] as const) {
        expect(
          allBlocks(contentOf(pages, route)).filter((b) => b.props.id === id),
          route,
        ).toHaveLength(1)
        expect(formsSeen(contentOf(pages, route)), route).not.toContain(id)
      }
    })
  })

  it('one demo after another leaves one form that shows, not one more each time', async () => {
    const shop = await openShop(HIDDEN[0]?.[1])
    for (const themeId of ['demo1', 'demo2', 'demo9', 'demo9', 'demo1']) {
      await choose(shop, themeId)
      const pages = await pagesOf(shop)
      for (const route of ['/', '/contact']) expect(formsSeen(contentOf(pages, route)), `${themeId} ${route}`).toHaveLength(1)
    }
  })
})

describe('a form of the owner that shows is the only one', () => {
  it.each(['demo1', 'demo2', 'demo9'])('%s adds none beside it, wherever it stands on the page', async (themeId) => {
    const direct = await openShop({ '/': [section('ContactForm', 'my-home-form')], '/contact': [section('InquiryForm', 'my-contact-form')] })
    const inside = await openShop({
      '/': [section('Section', 'my-section', { children: [section('ContactForm', 'my-home-form')] })],
      '/contact': [section('Columns', 'my-columns', { first: [section('InquiryForm', 'my-contact-form')], second: [] })],
    })
    const seen: Record<string, string[]> = {}
    for (const [name, shop] of Object.entries({ direct, inside })) {
      await choose(shop, themeId)
      const pages = await pagesOf(shop)
      for (const route of ['/', '/contact']) seen[`${name} ${route}`] = formsSeen(contentOf(pages, route))
    }
    expect(seen).toEqual({
      'direct /': ['my-home-form'],
      'direct /contact': ['my-contact-form'],
      'inside /': ['my-home-form'],
      'inside /contact': ['my-contact-form'],
    })
  })
})

describe('what the template panel reads', () => {
  const askTemplates = (siteId: unknown) => panelActions.templateChoicesAction(siteId, 'en')
  const askDemos = async (siteId: unknown): Promise<DemosAnswer> => {
    const ask = (panelActions as unknown as Record<string, unknown>).demoChoicesAction as
      | ((siteId: unknown, locale: unknown) => Promise<DemosAnswer>)
      | undefined
    expect(typeof ask, 'template-start-action exports demoChoicesAction(siteId, locale)').toBe('function')
    return (ask as NonNullable<typeof ask>)(siteId, 'en')
  }
  const as = (session: Shop) => env.requireSession.mockResolvedValue(session)

  it('first: the ten templates, no page of a demo, and no more than before the demos came', async () => {
    const shop = await openShop({ '/': [section('Heading', 'my-heading', { text: 'Since 1998' })] })
    as(shop)
    const first = await askTemplates(shop.siteId)
    const { demos: _demos, ...before } = await previewSiteTemplates(db, shop, shop.siteId, 'en')
    expect(first).toMatchObject({ ok: true, choices: before.choices })
    expect(before.choices.map((c) => c.templateId)).toEqual(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id))
    const sent = JSON.stringify(first)
    expect(sent).not.toMatch(/"demo\d+"/)
    // room for an empty list, not for a page
    expect(sent.length).toBeLessThanOrEqual(JSON.stringify({ ok: true, ...before }).length + 20)
  })

  it('first: works out no demo to answer', async () => {
    const shop = await openShop()
    as(shop)
    expect(await askTemplates(shop.siteId)).toMatchObject({ ok: true, fresh: true })
    expect(env.sectionsMade).toBe(0)
  })

  it('second: the twenty demos, each as its save will leave the shop, with nothing written', async () => {
    const shop = await openShop({ '/': [section('Heading', 'my-heading', { text: 'Since 1998' })] })
    as(shop)
    const before = await pagesOf(shop)
    const second = await askDemos(shop.siteId)
    expect(second.ok).toBe(true)
    expect(second.demos?.map((d) => d.demoId)).toEqual(DEMOS)
    expect(await pagesOf(shop)).toEqual(before)
    const said = second.demos?.find((d) => d.demoId === 'demo9')
    expect(said).toMatchObject({ themeId: 'demo9', kept: 1, addedPages: 7 })
    await choose(shop, 'demo9')
    expect(contentOf(await pagesOf(shop), '/')).toEqual(said?.home.content)
  })

  it('second: follows the shop, also right after a page was changed', async () => {
    const shop = await openShop({ '/': [section('Heading', 'my-heading', { text: 'Old words' })] })
    as(shop)
    expect(JSON.stringify(await askDemos(shop.siteId))).toContain('Old words')
    await sql(
      `UPDATE page SET draft_version = 2, draft_data = replace(draft_data::text, 'Old words', 'New words')::jsonb WHERE tenant_id = $1 AND route = '/'`,
      [shop.tenantId],
    )
    const again = JSON.stringify(await askDemos(shop.siteId))
    expect(again).toContain('New words')
    expect(again).not.toContain('Old words')
  })

  it('second: opens for the same people as the first', async () => {
    const shop = await openShop({ '/': [section('Heading', 'my-heading', { text: 'Only for this shop' })] })
    const neighbour = await openShop()
    const viewer = { ...shop, userId: await member(shop.tenantId, 'VIEWER') }
    as(shop)
    // whoever asks after the owner must not get what was worked out for the owner
    expect((await askDemos(shop.siteId)).ok).toBe(true)

    as(viewer)
    expect(await askTemplates(shop.siteId)).toMatchObject({ ok: true, canEdit: false })
    expect((await askDemos(shop.siteId)).ok).toBe(true)

    as(neighbour)
    expect(await askTemplates(shop.siteId)).toEqual({ ok: false })
    expect(await askDemos(shop.siteId)).toEqual({ ok: false })
    expect(JSON.stringify(await askDemos(neighbour.siteId))).not.toContain('Only for this shop')

    for (const siteId of ['', 'demo1', null, { id: shop.siteId }]) expect(await askDemos(siteId)).toEqual({ ok: false })
  })

  it('second: asks who is there before anything else', async () => {
    const shop = await openShop()
    await expect(askTemplates(shop.siteId)).rejects.toThrow('signed out')
    await expect(askDemos(shop.siteId)).rejects.toThrow('signed out')
    expect(env.getDb).not.toHaveBeenCalled()
  })

  it('second: a person who is no member of the shop gets what the first gives them, nothing', async () => {
    const shop = await openShop()
    as({ ...shop, userId: await member(shop.tenantId, null) })
    expect(await askTemplates(shop.siteId)).toEqual({ ok: false })
    expect(await askDemos(shop.siteId)).toEqual({ ok: false })
  })
})
