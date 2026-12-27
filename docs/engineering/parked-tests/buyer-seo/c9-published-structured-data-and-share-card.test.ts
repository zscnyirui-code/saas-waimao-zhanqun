// C9-02 and C9-03 on the site a merchant really publishes: real migrations, the real publish action, and the pages read
// back through the real storefront worker.
//  - C9-02: "structured data: organization, product, ...; product data only from confirmed facts; no price for a product whose
//    price is not public; no invented ratings or reviews".
//  - C9-03: "share cards: a summary is generated for every page".
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as { tenantId: string; userId: string } | null },
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { publishReleaseAction } from '../src/app/editor/actions'
import { createHomeDraft } from '../src/server/pages'

const target = globalThis as unknown as { __platformStorefrontTarget?: unknown }
const now = () => new Date('2026-12-14T06:00:00.000Z')

interface ShopSpec {
  readonly slug: string
  readonly legalName: string
  readonly sku: string
  readonly productSlug: string
  readonly title: string
  readonly description: string
  readonly moq: number
  readonly verified: boolean
}
interface Shop extends ShopSpec {
  readonly host: string
}

const LAMP: ShopSpec = {
  slug: 'c9-alpha-lamp',
  legalName: 'Alpha Lamp Manufacturing Sdn Bhd',
  sku: 'ALP-HB-240',
  productSlug: 'hb-240w-pro',
  title: 'Industrial High Bay HB-240W',
  description: 'Warehouse LED high bay luminaire.',
  moq: 137,
  verified: true,
}
const KETTLE: ShopSpec = {
  slug: 'c9-beta-kettle',
  legalName: 'Beta Kettle Appliances Co Ltd',
  sku: 'BET-KT-18',
  productSlug: 'kettle-k18',
  title: 'Commercial Kettle KT-18',
  description: 'Double-wall hotel kettle.',
  moq: 411,
  verified: true,
}
const UNVERIFIED: ShopSpec = { ...KETTLE, slug: 'c9-gamma-new', legalName: 'Gamma New Trading Ltd', sku: 'GAM-1', productSlug: 'gamma-one', verified: false }

const homePage = (title: string, factId: string): PageData => ({
  root: { props: { title, description: `${title} export site` } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: title, media: { kind: 'none' }, align: 'start' } },
    { type: 'FactoryStats', props: { id: 'stats-1', _v: 1, title: 'Factory scale', items: [{ label: 'Team', value: { $fact: factId } }] } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send inquiry',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

type Json = Record<string, unknown>
/** Every JSON-LD object in the page, with @graph and arrays flattened. */
function structuredData(html: string): Json[] {
  const flatten = (value: unknown): Json[] => {
    if (Array.isArray(value)) return value.flatMap(flatten)
    if (!value || typeof value !== 'object') return []
    const node = value as Json
    return node['@graph'] ? flatten(node['@graph']) : [node]
  }
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => flatten(JSON.parse(m[1] ?? 'null')))
}
const ofType = (html: string, type: string) => structuredData(html).filter((node) => [node['@type']].flat().includes(type))
const metaTag = (html: string, property: string) => new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(html)?.[1]
const linkCanonical = (html: string) => /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1]

describe('search and share data on a published merchant site', () => {
  let fixture: TestDb
  let db: Db
  let runtime: ReturnType<typeof createPlatformBackendRuntime>
  let worker: ReturnType<typeof createStorefrontWorker>
  let lamp: Shop
  let kettle: Shop
  let unverified: Shop

  const sql = <T extends Json>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)

  async function openAndPublish(spec: ShopSpec): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [spec.slug, spec.legalName],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${spec.slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'])", [tenantId])
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, spec.slug)
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      host,
      tenantId,
      siteId,
    ])
    if (spec.verified) {
      await sql(
        `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
         VALUES ($1::uuid, 'APPROVED', 'MY', $2, $3, 'Rep A', 'Shah Alam', now(), now(), now())`,
        [tenantId, `REG-${spec.slug}`, spec.legalName],
      )
      await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1::uuid", [tenantId])
    }

    const repos = createPgDatabaseRepositories(db)
    const draftFact = (subjectType: 'COMPANY' | 'PRODUCT', subjectId: string | null, attributeKey: string, n: number, unit?: string) =>
      repos.createDraftFactInDb({
        tenantId,
        userId,
        subjectType,
        subjectId,
        attributeKey,
        origin: 'OWNER_INPUT',
        value: { t: 'number', n, ...(unit ? { unit } : {}) },
      })
    const confirm = async (factId: string) => (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId })).confirmed.id

    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      tenantId,
      userId,
      sku: spec.sku,
      modelNo: spec.sku,
      nameZh: spec.title,
      slug: spec.productSlug,
      status: 'ACTIVE',
    })
    await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', $3, $4, ARRAY['Sealed housing'], ARRAY['Warehouses'], 'USER', $5::uuid)`,
        [tenantId, product.id, spec.title, spec.description, userId],
      ),
    )
    await confirm((await draftFact('PRODUCT', product.id, 'moq', spec.moq, 'pcs')).id)
    // Never confirmed by the merchant, so it must stay out of everything public.
    await draftFact('PRODUCT', product.id, 'beam_angle', 77, 'deg')
    const staff = await confirm((await draftFact('COMPANY', null, 'employee_count', 180)).id)

    const home = homePage(`${spec.title} Factory`, staff)
    await createHomeDraft(db, { tenantId, userId }, siteId, 'en', home)
    sessionRef.current = { tenantId, userId }
    expect(await publishReleaseAction(home, 'en')).toMatchObject({ ok: true, status: 'LIVE' })
    sessionRef.current = null
    return { ...spec, host }
  }

  async function read(shop: Shop, pathname: string): Promise<string> {
    const res = await worker.fetch(new Request(`https://${shop.host}${pathname}`))
    expect(res.status, `${shop.host}${pathname}`).toBe(200)
    return res.text()
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('no outside request')
      }),
    )
    fixture = await createTestDb()
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    runtime = createPlatformBackendRuntime({ now })
    worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    target.__platformStorefrontTarget = { siteEngine: runtime.siteEngine, edgeKv: runtime.adapters.edgeKv, now }
    lamp = await openAndPublish(LAMP)
    kettle = await openAndPublish(KETTLE)
    unverified = await openAndPublish(UNVERIFIED)
  }, 150_000)

  afterAll(async () => {
    target.__platformStorefrontTarget = null
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await fixture?.close()
  })

  it('a product page describes the product to search engines with confirmed facts only', async () => {
    const html = await read(lamp, `/products/${lamp.productSlug}`)
    expect(html).toContain('<meta name="robots" content="index, follow">')
    expect(html).toContain('137 pcs')

    const products = ofType(html, 'Product')
    expect(products).toHaveLength(1)
    const product = products[0] as Json
    expect(product).toMatchObject({
      '@context': 'https://schema.org',
      name: lamp.title,
      sku: lamp.sku,
      description: lamp.description,
      url: `https://${lamp.host}/products/${lamp.productSlug}`,
    })
    const properties = product.additionalProperty as Json[]
    expect(properties).toHaveLength(1)
    expect(properties[0]).toMatchObject({ '@type': 'PropertyValue' })
    expect(JSON.stringify(properties[0])).toContain('137')

    const raw = JSON.stringify(products)
    expect(raw).not.toContain('77')
    // The merchant published no price and has no reviews.
    expect(raw).not.toMatch(/"(offers|price|aggregateRating|review)"/)
  })

  it('each workspace describes its own product, and an ordinary page is not marked as a product', async () => {
    const other = ofType(await read(kettle, `/products/${kettle.productSlug}`), 'Product')
    expect(other).toHaveLength(1)
    expect(other[0]).toMatchObject({ name: kettle.title, sku: kettle.sku })
    expect(JSON.stringify(other)).not.toMatch(/ALP-HB-240|HB-240W|Alpha Lamp|137/)
    expect(ofType(await read(lamp, '/contact'), 'Product')).toEqual([])
  })

  it('the home page names the company behind the site', async () => {
    for (const shop of [lamp, kettle]) {
      const companies = ofType(await read(shop, '/'), 'Organization')
      expect(companies).toHaveLength(1)
      const company = companies[0] as Json
      expect([company.name, company.legalName]).toContain(shop.legalName)
      expect(String(company.url).replace(/\/$/, '')).toBe(`https://${shop.host}`)
    }
  })

  it('a site search engines may not index carries no product or company data', async () => {
    const html = await read(unverified, `/products/${unverified.productSlug}`)
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(ofType(html, 'Product')).toEqual([])
    expect(ofType(await read(unverified, '/'), 'Organization')).toEqual([])
  })

  it.each(['/factory', '/oem-odm', '/downloads', '/zh-CN/factory'])('sharing %s shows a card with title, summary and address', async (pathname) => {
    const html = await read(lamp, pathname)
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]
    const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1]
    expect(title).toBeTruthy()
    expect(description).toBeTruthy()
    expect(metaTag(html, 'og:title')).toBe(title)
    expect(metaTag(html, 'og:description')).toBe(description)
    expect(metaTag(html, 'og:url')).toBe(`https://${lamp.host}${pathname}`)
    expect(linkCanonical(html)).toBe(`https://${lamp.host}${pathname}`)
    expect(metaTag(html, 'og:type')).toBe('website')
    expect(metaTag(html, 'og:locale')).toBe(pathname.startsWith('/zh-CN') ? 'zh-CN' : 'en')
  })
})
