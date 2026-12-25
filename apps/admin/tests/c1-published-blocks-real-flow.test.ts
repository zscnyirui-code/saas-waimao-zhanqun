// What a buyer finds inside the blocks of a published page: the product grid shows the shop's products, the certificate
// wall its confirmed certificates, and company figures marked "not on the website" stay off the generated pages.
// Real migrations, `admin` entry, the real draft generator and the real publish; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

type Shop = { tenantId: string; userId: string; slug: string }
type Block = PageData['content'][number]

describe('blocks on a published page', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const asOwner = <T>(shop: Shop, sql: string, params: unknown[] = []) =>
    db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)

  const openShop = async (slug: string): Promise<Shop> => {
    const shop = { tenantId: randomUUID(), userId: randomUUID(), slug }
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, slug],
    )
    await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    return shop
  }
  const generate = (shop: Shop) => generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

  const addCategory = async (shop: Shop, slug: string, parentId: string | null = null) => {
    const id = randomUUID()
    await asOwner(shop, 'INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug) VALUES ($1, $2, $3, $4, $4)', [
      id,
      shop.tenantId,
      parentId,
      slug,
    ])
    return id
  }
  const addProduct = async (shop: Shop, name: string, categoryId: string | null, status: 'ACTIVE' | 'DRAFT' = 'ACTIVE') => {
    const key = name.toLowerCase().replace(/ /g, '-')
    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      tenantId: shop.tenantId,
      userId: shop.userId,
      ...(categoryId ? { categoryId } : {}),
      sku: key,
      modelNo: name,
      nameZh: name,
      slug: key,
      status,
    })
    return product.id
  }

  const addCertificate = async (shop: Shop, label: string, confirmed: boolean) => {
    const repos = createPgDatabaseRepositories(db)
    const certId = randomUUID()
    await asOwner(
      shop,
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, standard, issuer, applicable_models, holder_name, holder_is_self, claim_scope, valid_until, created_by)
       VALUES ($1, $2, 'CB', $3, 'IEC 60598', 'DEKRA', ARRAY['HB-1'], $4, true, 'AS_HOLDER', (now() AT TIME ZONE 'UTC')::date + 90, $5)`,
      [certId, shop.tenantId, label, `${shop.slug} Lighting`, shop.userId],
    )
    const fact = await repos.createDraftFactInDb({
      tenantId: shop.tenantId,
      userId: shop.userId,
      subjectType: 'CERTIFICATE',
      subjectId: certId,
      attributeKey: 'certificate',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text: label },
    })
    if (!confirmed) return
    await asOwner(shop, `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, created_by) VALUES ($1, $2, 'CERTIFICATE', $3, $4)`, [
      shop.tenantId,
      fact.id,
      certId,
      shop.userId,
    ])
    await asPlatform(
      `UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(),
              check_result = '{"cert_no":"match","holder":"match","validity":"match","models":"match"}'::jsonb
        WHERE tenant_id = $1 AND fact_id = $2`,
      [shop.tenantId, fact.id],
    )
    await repos.confirmFactInDb({ tenantId: shop.tenantId, actor: { type: 'USER', id: shop.userId }, factId: fact.id })
  }

  /** Puts the blocks above the generated home page's content, saves the draft and publishes it, as the editor does. */
  const publishHome = async (shop: Shop, blocks: readonly Block[] = []) => {
    env.session = shop
    const draft = await loadHomeDraft(db, shop, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    let page = draft.page
    let version = draft.draftVersion
    if (blocks.length > 0) {
      const ids = new Set(blocks.map((b) => b.props.id))
      page = { ...page, content: [...blocks, ...page.content.filter((b) => !ids.has(b.props.id))] }
      const saved = await saveDraft(db, shop, {
        pageId: draft.pageId,
        baseVersion: version,
        locale: 'en',
        uiLocale: 'en',
        data: page,
        requiredBlockIds: requiredBlockIdsOf(draft.page),
      })
      if (!saved.ok) throw new Error(`draft not saved: ${JSON.stringify(saved)}`)
      version = saved.draftVersion
    }
    const files = new Map<string, string>()
    const storefrontTarget = {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
          for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
          return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget
    const result = await runPublishRelease(page, 'en', {
      target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: version },
      storefrontTarget,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    return files
  }

  const section = (html: string | undefined, id: string) => new RegExp(`<section id="${id}"[\\s\\S]*?</section>`).exec(html ?? '')?.[0] ?? ''
  const cards = (html: string) => [...html.matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => m[1])
  const grid = (id: string, source: Record<string, unknown>, limit = 12) =>
    ({ type: 'ProductGrid', props: { id, _v: 1, title: 'Products', source, limit, columns: 3, showInquiryButton: true } }) as Block

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('fills "all products" and "one category" product grids with the shop’s own active products', async () => {
    const shop = await openShop('grid-shop')
    const other = await openShop('grid-other')
    const indoor = await addCategory(shop, 'indoor')
    const panels = await addCategory(shop, 'panels', indoor)
    const outdoor = await addCategory(shop, 'outdoor')
    await addProduct(shop, 'Panel One', panels)
    await addProduct(shop, 'Downlight Two', indoor)
    await addProduct(shop, 'Flood Three', outdoor)
    await addProduct(shop, 'Secret Draft', indoor, 'DRAFT')
    await addProduct(other, 'Foreign Lamp', null)
    await generate(shop)

    const files = await publishHome(shop, [
      grid('grid-all', { kind: 'all' }),
      grid('grid-first', { kind: 'all' }, 2),
      grid('grid-indoor', { kind: 'category', categoryId: indoor }),
    ])
    const home = files.get('index.html')

    const all = section(home, 'grid-all')
    expect(cards(all).sort()).toEqual(['Downlight Two', 'Flood Three', 'Panel One'])
    expect(all).toContain('href="/products/flood-three"')
    expect(files.has('products/flood-three/index.html')).toBe(true)
    expect(cards(section(home, 'grid-first'))).toHaveLength(2)
    // a category includes the products filed under its sub-categories
    expect(cards(section(home, 'grid-indoor')).sort()).toEqual(['Downlight Two', 'Panel One'])
    expect(home).not.toContain('Secret Draft')
    expect(home).not.toContain('Foreign Lamp')
  }, 60_000)

  it('lists the confirmed certificates on an "all certificates" wall, and no other shop’s', async () => {
    const shop = await openShop('cert-shop')
    const other = await openShop('cert-other')
    await addCertificate(shop, 'CB-7001-OWN', true)
    await addCertificate(shop, 'CB-7002-UNCONFIRMED', false)
    await addCertificate(other, 'CB-9001-FOREIGN', true)
    await generate(shop)

    const wall = { type: 'CertificateWall', props: { id: 'certs', _v: 1, title: 'Our certificates', source: { kind: 'all' }, showNumber: true } } as Block
    const home = (await publishHome(shop, [wall])).get('index.html')

    expect([...section(home, 'certs').matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1])).toEqual(['CB-7001-OWN'])
    expect(home).not.toContain('CB-7002-UNCONFIRMED')
    expect(home).not.toContain('CB-9001-FOREIGN')
  }, 60_000)

  it('keeps company figures off the generated pages once the merchant sets them to "not on the website"', async () => {
    const shop = await openShop('figures-shop')
    const other = await openShop('figures-other')
    for (const [who, year, city] of [
      [shop, 1987, 'Penang works'],
      [other, 2004, 'Ipoh works'],
    ] as const) {
      await asOwner(
        who,
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'COMPANY', 'founded_year', $2::jsonb, 'OWNER_INPUT', 'CONFIRMED', $3, now()),
                ($1, 'COMPANY', 'factory_location', $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $3, now())`,
        [who.tenantId, JSON.stringify({ t: 'number', n: year }), who.userId, JSON.stringify({ t: 'text', text: city })],
      )
      await generate(who)
    }
    const pages = (files: Map<string, string>) => [files.get('index.html') ?? '', files.get('company/index.html') ?? '']

    for (const html of pages(await publishHome(shop))) expect(section(html, 'company-facts')).toMatch(/<td>1,?987<\/td>/)

    await asPlatform(
      `UPDATE company_profile SET field_visibility = coalesce(field_visibility, '{}'::jsonb) || '{"numericFacts":"private"}' WHERE tenant_id = $1`,
      [shop.tenantId],
    )
    for (const html of pages(await publishHome(shop))) {
      expect(html).not.toMatch(/<td>1,?987<\/td>/)
      expect(html).not.toMatch(/founded year/i)
      // the other confirmed fact is not a hidden figure and stays
      expect(section(html, 'company-facts')).toContain('<td>Penang works</td>')
    }
    // one shop's choice does not change another shop's site
    for (const html of pages(await publishHome(other))) expect(section(html, 'company-facts')).toMatch(/<td>2,?004<\/td>/)
  }, 60_000)
})
