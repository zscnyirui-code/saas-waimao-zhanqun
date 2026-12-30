// What publishing puts into the merchant's sections is what the editor canvas is given: the live products for the list at
// /products, the confirmed company figures for the company page, and the certificates on record. Real draft, real publish;
// only the storage target is captured.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('./db.ts', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { toPuckData } from '@/editor/puck-data'
import { readCanvasSite } from '@/server/canvas-site'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

const list = (id: string, more: object = {}) => ({
  type: 'Catalog',
  props: { id, _v: 1, title: id, filterGroups: [], items: [], reviews: [], suggestions: [], ...more },
})
const numbers = (id: string) => ({ type: 'FactoryStats', props: { id, _v: 1, title: 'In numbers', items: [], examples: true } })
const PAGES = {
  '/products': ['CUSTOM', [list('put-away', { hidden: true }), list('first'), list('second')]],
  '/factory': [
    'FACTORY',
    [
      numbers('numbers'),
      { type: 'Section', props: { id: 'area', _v: 1, background: 'surface', width: 'container', padding: 'normal', children: [numbers('inside')] } },
      { type: 'CertificateWall', props: { id: 'wall', _v: 1, title: 'Certificates', source: { kind: 'all' }, showNumber: false } },
      { type: 'CertificateWall', props: { id: 'wall-numbers', _v: 1, title: 'Certificates', source: { kind: 'all' }, showNumber: true } },
    ],
  ],
} as const

async function openShop(slug: string, factory?: readonly object[]) {
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  env.session = shop
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const asOwner = <T>(sql: string, params: unknown[]) => db.asTenant({ ...shop, actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)
  for (const [route, [type, content]] of Object.entries(PAGES))
    await asOwner(
      `INSERT INTO page (tenant_id, site_id, page_type, route, draft_data)
       SELECT $1, id, $2, $3, jsonb_build_object('schemaVersion', 1, 'locales', jsonb_build_object('en', $4::jsonb)) FROM site WHERE tenant_id = $1`,
      [shop.tenantId, type, route, JSON.stringify({ root: { props: { title: route } }, content: route === '/factory' ? (factory ?? content) : content })],
    )
  return { shop, asOwner }
}

async function confirmFigures({ shop, asOwner }: Awaited<ReturnType<typeof openShop>>) {
  for (const [key, text] of [
    ['founded_year', '2009'],
    ['factory_area', '12000 square metres'],
  ])
    await asOwner(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', $2, jsonb_build_object('t', 'text', 'text', $3::text), 'OWNER_INPUT', 'CONFIRMED', $4, now())`,
      [shop.tenantId, key, text, shop.userId],
    )
}

async function publish(shop: { tenantId: string; userId: string }) {
  const draft = await loadHomeDraft(db, shop, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
  const files = new Map<string, string>()
  const storefrontTarget = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  const result = await runPublishRelease(toPuckData(draft.page as unknown as PageData), 'en', {
    target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    storefrontTarget,
  })
  expect(result).toMatchObject({ ok: true })
  const read = await readCanvasSite({ ...shop, role: 'OWNER' } as never, 'en')
  const section = (page: string, id: string) => new RegExp(`<section id="${id}"[\\s\\S]*?</section>`).exec(files.get(`${page}/index.html`) ?? '')?.[0] ?? ''
  type Records = NonNullable<typeof read.records> & {
    shopListing?: { totalCount: number; items: { name: string; specSummary?: string }[] }
    companyFigures?: { label: string; value: string }[]
    numberedCertificateNames?: string[]
  }
  const ids = [...(files.get('factory/index.html') ?? '').matchAll(/<(?:section|header) id="([^"]+)" class="block/g)].map((m) => m[1])
  return { section, ids, records: read.records as Records }
}
const texts = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'))].map((m) => m[1])

it('fills the same sections with the same content on the site and in the editor', async () => {
  const opened = await openShop('filled')
  const { shop } = opened
  for (const name of ['Panel One', 'Flood Two']) {
    const slug = name.toLowerCase().replace(' ', '-')
    await createExtendedPgRepositories(db).upsertProductInDb({ ...shop, sku: slug, modelNo: name, nameZh: name, slug, status: 'ACTIVE' })
  }
  await confirmFigures(opened)
  const { section, records } = await publish(shop)

  // the first list that is on the site, and only that one
  const { shopListing, companyFigures } = records
  expect(shopListing?.totalCount).toBe(2)
  expect(shopListing?.items.map((item) => item.name).sort()).toEqual(['Flood Two', 'Panel One'])
  expect(texts(section('products', 'first'), 'h3')).toEqual(shopListing?.items.map((item) => item.name))
  expect(section('products', 'second')).not.toContain('Panel One')
  expect(section('products', 'put-away')).toBe('')

  expect(companyFigures).toEqual([
    { label: 'Factory Area', value: '12000 square metres' },
    { label: 'Founded Year', value: '2009' },
  ])
  // the figures stand in the merchant's own section, with no table beside it that the editor does not show
  for (const id of ['numbers', 'inside']) {
    expect(texts(section('factory', id), 'dt')).toEqual(companyFigures?.map((figure) => figure.label))
    expect(texts(section('factory', id), 'dd')).toEqual(companyFigures?.map((figure) => figure.value))
  }
  expect(section('factory', 'confirmed-company-facts')).toBe('')
  expect(records.pages).toContainEqual(expect.objectContaining({ route: '/factory', type: 'FACTORY' }))
}, 120_000)

it('gives the editor the certificates that the wall lists on the site, with and without their numbers', async () => {
  const { shop, asOwner } = await openShop('certified')
  const certificateId = randomUUID()
  await asOwner(
    `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, standard, issuer, applicable_models, holder_name, holder_is_self, claim_scope, valid_until, created_by)
     VALUES ($1, $2, 'CB', 'CB-7001', 'IEC 60598', 'DEKRA', ARRAY['HB-1'], 'certified Lighting', true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 90, $3)`,
    [certificateId, shop.tenantId, shop.userId],
  )
  const [fact] = await asOwner<{ id: string }>(
    `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status)
     VALUES ($1, 'COMPANY', 'cb_certification', '{"t":"text","text":"CB"}', 'OWNER_INPUT', 'DRAFT') RETURNING id`,
    [shop.tenantId],
  )
  await asOwner(`INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by) VALUES ($1, $2, 'CERTIFICATE', $3, $4)`, [
    shop.tenantId,
    fact?.id,
    certificateId,
    shop.userId,
  ])
  await asPlatform(
    `UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(),
            check_result = '{"cert_no":"match","holder":"match","validity":"match","models":"match"}'::jsonb WHERE fact_id = $1`,
    [fact?.id],
  )
  await asOwner(`UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE id = $1`, [fact?.id, shop.userId])
  const { section, records } = await publish(shop)
  const [plain, numbered] = ['wall', 'wall-numbers'].map((id) => texts(section('factory', id), 'li'))
  expect(plain).toHaveLength(1)
  expect(numbered?.[0]).toContain('CB-7001')
  expect(records.certificateNames).toEqual(plain)
  expect(records.numberedCertificateNames).toEqual(numbered)
}, 120_000)

it('gives the editor nothing to fill in while the shop has nothing', async () => {
  const { shop } = await openShop('empty')
  const { records, section } = await publish(shop)
  expect(records.shopListing).toBeUndefined()
  expect(records.companyFigures).toEqual([])
  expect(records.certificateNames).toEqual([])
  expect(section('factory', 'confirmed-company-facts')).toBe('')
}, 120_000)

// the company page a template left in a shop before templates had examples of their own, word for word
const HEADING = { type: 'PageHeader', props: { id: 'heading', _v: 1, title: 'Company Profile', _variant: 'banded', showBreadcrumb: true } }
const EMPTY_NUMBERS = { type: 'FactoryStats', props: { id: 'old-numbers', _v: 1, items: [] } }
const CTA = {
  type: 'CtaBanner',
  props: { id: 'cta', _v: 1, action: { link: { kind: 'inquiry' }, label: 'Contact us' }, headline: 'Ready to start your project?' },
}
const OLD_EXAMPLES = [
  { type: 'TeamGrid', props: { id: 'team', _v: 1, title: 'Engineering & Sales Team', members: [], _variant: 'grid' } },
  { type: 'CompanyTimeline', props: { id: 'milestones', _v: 1, title: 'Company Milestones', milestones: [] } },
  { type: 'CaseStudies', props: { id: 'cases', _v: 1, items: [{ title: 'Case title', results: [], summary: 'Case summary' }], _variant: 'cards' } },
]
it.each([
  ['had-empty-numbers', [HEADING, EMPTY_NUMBERS, ...OLD_EXAMPLES, CTA]],
  ['had-no-numbers', [HEADING, ...OLD_EXAMPLES, CTA]],
])(
  'keeps the table of company facts on a page that has it today because its old examples are left out: %s',
  async (slug, content) => {
    const opened = await openShop(slug, content)
    await confirmFigures(opened)
    const { section, ids } = await publish(opened.shop)
    const table = section('factory', 'confirmed-company-facts')
    for (const word of ['Factory Area', '12000 square metres', 'Founded Year', '2009']) expect(table.split(word)).toHaveLength(2)
    // right after the heading, and the old examples stay out
    expect(ids.slice(0, 2)).toEqual(['heading', 'confirmed-company-facts'])
    for (const { props } of OLD_EXAMPLES) expect(ids).not.toContain(props.id)
  },
  120_000,
)

it('adds no table to a page that lost nothing and has no numbers section', async () => {
  const opened = await openShop('no-numbers', [HEADING, CTA])
  await confirmFigures(opened)
  expect((await publish(opened.shop)).ids).toEqual(['heading', 'cta'])
}, 120_000)
