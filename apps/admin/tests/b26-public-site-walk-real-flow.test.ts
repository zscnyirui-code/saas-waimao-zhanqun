// What a new merchant's walk found on the generated public site: the home page lists the products, the inquiry form is
// ready without a visit to the designer, specification labels and values read as a buyer expects, no minimum order nobody
// confirmed is shown, and a site published with older page templates says so until it is published again.
// Real migrations, `admin` entry, the real draft generator and publish; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import { loadSiteOverview } from '@/server/site-overview'
import { rollbackSiteRelease, triggerExplicitSitePublish } from '@/server/site-releases'

type Shop = { tenantId: string; userId: string; slug: string }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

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

const addProduct = async (shop: Shop, name: string) => {
  const key = name.toLowerCase().replace(/ /g, '-')
  const product = await createExtendedPgRepositories(db).upsertProductInDb({
    tenantId: shop.tenantId,
    userId: shop.userId,
    sku: key,
    modelNo: name,
    nameZh: name,
    slug: key,
    status: 'ACTIVE',
  })
  return product.id
}
const addFact = async (shop: Shop, productId: string, attributeKey: string, value: Record<string, unknown>) => {
  const repos = createPgDatabaseRepositories(db)
  const fact = await repos.createDraftFactInDb({
    tenantId: shop.tenantId,
    userId: shop.userId,
    subjectType: 'PRODUCT',
    subjectId: productId,
    attributeKey,
    origin: 'OWNER_INPUT',
    value: value as never,
  })
  await repos.confirmFactInDb({ tenantId: shop.tenantId, actor: { type: 'USER', id: shop.userId }, factId: fact.id })
}

const captured = () => {
  const files = new Map<string, string>()
  const target = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  return { files, target }
}

const publishHome = async (shop: Shop) => {
  env.session = shop
  const draft = await loadHomeDraft(db, shop, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
  const { files, target } = captured()
  const result = await runPublishRelease(draft.page, 'en', {
    target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    storefrontTarget: target,
  })
  expect(result).toMatchObject({ ok: true, status: 'LIVE' })
  return files
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('the generated public site of a new merchant', () => {
  it('has a usable inquiry form from the start', async () => {
    const shop = await openShop('form-shop')
    await generate(shop)
    const [site] = await asPlatform<{ settings: { inquiryForm?: { fields: { key: string }[] }; inquiryFormDesigner?: unknown[] } }>(
      'SELECT settings FROM site WHERE tenant_id = $1',
      [shop.tenantId],
    )
    expect(site?.settings.inquiryForm?.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['email', 'name', 'message']))
    expect(site?.settings.inquiryFormDesigner).toHaveLength(7)

    // a merchant's own form survives generating again
    await asPlatform(`UPDATE site SET settings = jsonb_set(settings, '{inquiryForm,postSubmitMessageEn}', '"Mine"') WHERE tenant_id = $1`, [shop.tenantId])
    await generate(shop)
    const [again] = await asPlatform<{ message: string }>(
      `SELECT settings -> 'inquiryForm' ->> 'postSubmitMessageEn' AS message FROM site WHERE tenant_id = $1`,
      [shop.tenantId],
    )
    expect(again?.message).toBe('Mine')
  }, 60_000)

  it('lists the live products on the home page, with proper labels and no unconfirmed minimum order', async () => {
    const shop = await openShop('walk-shop')
    const other = await openShop('walk-other')
    await generate(shop)

    // nothing on sale yet: no empty product section
    expect((await publishHome(shop)).get('index.html')).not.toContain('block-productgrid')

    const lamp = await addProduct(shop, 'Downlight One')
    const flood = await addProduct(shop, 'Flood Two')
    await addProduct(other, 'Foreign Lamp')
    await addFact(shop, lamp, 'ip_rating', { t: 'enum', code: 'ip44' })
    await addFact(shop, lamp, 'color_temperature_cct', { t: 'number', n: 3000, unit: 'K' })
    await addFact(shop, lamp, 'cri_ra', { t: 'number', n: 90 })
    await addFact(shop, flood, 'moq', { t: 'number', n: 1 })

    const files = await publishHome(shop)
    const home = files.get('index.html') ?? ''
    expect(home).toContain('Downlight One')
    expect(home).toContain('Flood Two')
    expect(home).not.toContain('Foreign Lamp')

    const detail = files.get('products/downlight-one/index.html') ?? ''
    for (const label of ['Color Temperature (CCT)', 'Color Rendering Index (CRI)', 'Ingress Protection (IP)']) expect(detail).toContain(label)
    expect(detail).toContain('<td>IP44</td>')
    expect(detail).not.toMatch(/Cri Ra|Ip Rating|Temperature Cct|ip44</)

    const basket = files.get('inquiry-basket/index.html') ?? ''
    expect(basket).toMatch(/data-sku="downlight-one"[^>]*data-moq="0"/)
    expect(basket).toMatch(/data-sku="flood-two"[^>]*data-moq="1"/)
  }, 90_000)

  it('says the live site was published with older page templates until it is published again', async () => {
    const shop = await openShop('stale-shop')
    const other = await openShop('stale-other')
    env.session = shop
    await generate(shop)
    await publishHome(shop)
    expect((await loadSiteOverview(db, shop))?.outdatedTemplates).toBe(false)

    // a release from before the templates were versioned
    await asPlatform(`UPDATE site_spec_version SET spec = spec - 'pageTemplates' WHERE tenant_id = $1`, [shop.tenantId])
    expect((await loadSiteOverview(db, shop))?.outdatedTemplates).toBe(true)
    expect((await loadSiteOverview(db, other))?.outdatedTemplates ?? false).toBe(false)
    const [old] = await asPlatform<{ id: string }>(`SELECT id FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'`, [shop.tenantId])

    await publishHome(shop)
    expect((await loadSiteOverview(db, shop))?.outdatedTemplates).toBe(false)

    // rolling back compiles the earlier pages with today's templates
    vi.stubEnv('APP_PROFILE', 'local')
    expect((await rollbackSiteRelease(db, shop, String(old?.id))).ok).toBe(true)
    expect((await loadSiteOverview(db, shop))?.outdatedTemplates).toBe(false)

    await triggerExplicitSitePublish(db, shop, 'en')
    expect((await loadSiteOverview(db, shop))?.outdatedTemplates).toBe(false)
  }, 90_000)
})
