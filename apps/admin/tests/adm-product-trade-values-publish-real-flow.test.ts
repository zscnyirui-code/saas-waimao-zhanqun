// ADMIN:/products, STOREFRONT product page: a changed MOQ, carton size or weight waits for confirmation and the public page keeps the
// confirmed values until then. Real route handlers -> PGlite -> real publish action -> storefront worker.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { POST as confirmFact } from '@/app/api/merchant/facts/[factId]/confirm/route'
import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { GET as listProducts } from '@/app/api/merchant/products/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget } from '@/server/editor-publish'
import { generateMerchantInquiryBilingualDraft } from '@/server/inquiry-bilingual-draft'
import { createHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const { sessionMock, getDbMock } = vi.hoisted(() => ({ sessionMock: vi.fn(), getDbMock: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: sessionMock, currentSession: sessionMock }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

afterEach(() => {
  configureStorefrontPublishTarget(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const origin = 'https://merchant.example.test'

function home(): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core blocks')
  return {
    root: { props: { title: 'Pendant Lamps' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero-1', headline: 'Pendant Lamps' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inq-1', title: 'Request Quote' } },
    ],
  }
}

/** Spec rows as a buyer reads them: label -> value. */
function specRows(html: string): Record<string, string> {
  const text = (cell: string) =>
    cell
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  const rows: Record<string, string> = {}
  for (const m of html.matchAll(/<(th|dt)\b[^>]*>([\s\S]*?)<\/\1>\s*<(td|dd)\b[^>]*>([\s\S]*?)<\/\3>/g)) rows[text(m[2] ?? '')] = text(m[4] ?? '')
  return rows
}

const BEFORE = { moq: '200', cartonDimensionsMm: '600x400x300', grossWeightKg: '12.5' }
const AFTER = { moq: '250', cartonDimensionsMm: '620x410x310', grossWeightKg: '13.2' }

it('publishes confirmed trade values only, under readable names, and the new ones after confirmation', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No external network calls allowed')
    }),
  )
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)
    const now = () => new Date('2026-12-14T09:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const worker = createStorefrontWorker({
      runtime,
      nowMs: () => now().getTime(),
      pgEdge: {
        edgeDb: createEntryDb(fixture.appDriver, 'edge'),
        resolveSiteTarget: ({ hostname, pointer }) => ({
          tenantId: pointer.tenantId,
          siteId,
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `https://${hostname}/`,
        }),
      },
    })
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv: runtime.adapters.edgeKv, now })

    const tenantId = randomUUID()
    const otherTenantId = randomUUID()
    const siteId = randomUUID()
    const ownerId = randomUUID()
    const otherOwnerId = randomUUID()
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'trade-values')
    const platform = <T>(sql: string, params: unknown[] = []) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T>(sql, params)).rows
      })
    for (const [tenant, slug, user] of [
      [tenantId, 'trade-values', ownerId],
      [otherTenantId, 'other-trade', otherOwnerId],
    ] as const) {
      await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [user, `${slug}@example.test`])
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Trade Values Ltd', '示例灯具', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await platform("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [tenant, user])
    }
    await platform("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])", [siteId, tenantId])
    await platform("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
      host,
      tenantId,
      siteId,
    ])

    const owner = { tenantId, userId: ownerId }
    const other = { tenantId: otherTenantId, userId: otherOwnerId }
    const repos = createExtendedPgRepositories(db)
    const make = (member: typeof owner) =>
      repos.upsertProductInDb({ ...member, sku: 'PD-22', modelNo: 'PD-22', nameZh: '吊灯', slug: 'pd-22', status: 'ACTIVE' })
    const product = await make(owner)
    const theirs = await make(other)

    const request = (path: string, method: string, body?: object) =>
      new Request(`${origin}${path}`, {
        method,
        headers: { origin, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    const save = async (member: typeof owner, productId: string, values: object) => {
      sessionMock.mockResolvedValue(member)
      const response = await patchBasic(request(`/api/merchant/products/${productId}/basic`, 'PATCH', values), {
        params: Promise.resolve({ productId }),
      })
      expect(response.status).toBe(200)
      return ((await response.json()) as { product: Record<string, unknown> }).product
    }
    const confirmAll = async (member: typeof owner) => {
      sessionMock.mockResolvedValue(member)
      for (const { id } of await platform<{ id: string }>("SELECT id FROM fact WHERE tenant_id = $1 AND status = 'DRAFT'", [member.tenantId])) {
        const response = await confirmFact(request(`/api/merchant/facts/${id}/confirm`, 'POST', {}), { params: Promise.resolve({ factId: id }) })
        expect(response.status).toBe(200)
      }
    }
    const factsOf = (tenant: string) =>
      platform<{ key: string; status: string; value: string }>(
        `SELECT attribute_key AS key, status, coalesce(value->>'n', value->>'text') AS value FROM fact
          WHERE tenant_id = $1 ORDER BY attribute_key, status, value`,
        [tenant],
      )
    const publish = async () => {
      sessionMock.mockResolvedValue(owner)
      const document = home()
      const published = await publishReleaseAction(toPuckData(document), 'en')
      if (!published.ok) throw new Error(`Expected publish ok, got ${published.code}`)
    }
    const read = async (path: string) => {
      const response = await worker.fetch(new Request(`https://${host}${path}`))
      expect(response.status, path).toBe(200)
      return specRows(await response.text())
    }
    const expectPublic = async (values: typeof BEFORE) => {
      expect(await read('/products/pd-22')).toEqual(
        expect.objectContaining({
          'Carton size (mm)': values.cartonDimensionsMm,
          'Gross weight (kg)': `${values.grossWeightKg} kg`,
          'Units per carton': '20 pcs',
        }),
      )
      const chinese = await read('/zh-CN/products/pd-22')
      expect(chinese).toEqual(
        expect.objectContaining({
          '外箱尺寸 (mm)': values.cartonDimensionsMm,
          '整箱毛重 (kg)': `${values.grossWeightKg} kg`,
          每箱数量: '20 pcs',
        }),
      )
      expect(Object.values(chinese).join(' ')).toContain(values.moq)
    }

    await save(owner, product.id, { ...BEFORE, unitsPerCarton: '20' })
    await confirmAll(owner)
    await save(other, theirs.id, BEFORE)
    await confirmAll(other)
    const theirFacts = await factsOf(otherTenantId)
    await createHomeDraft(db, owner, siteId, 'en', home())
    await publish()
    await expectPublic(BEFORE)

    // An inquiry from the published product page is stored with that product, whatever the browser claims, and the draft quotes it
    const ask = async (path: string, extra: Record<string, string> = {}) => {
      const idempotencyKey = randomUUID()
      const response = await worker.fetch(
        new Request(`https://${host}/_api/inquiry`, {
          method: 'POST',
          headers: { origin: `https://${host}`, 'content-type': 'application/x-www-form-urlencoded', referer: `https://${host}${path}` },
          body: new URLSearchParams({
            name: 'Jonas Weber',
            email: 'jonas@buyer.example.test',
            message: 'Please send your best price.',
            consent: 'true',
            idempotencyKey,
            'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX',
            ...extra,
          }),
        }),
      )
      expect(response.status, await response.clone().text()).toBeLessThan(300)
      const [row] = await platform<{ id: string; viewed: string[] }>('SELECT id, viewed_product_ids AS viewed FROM inquiry WHERE idempotency_key = $1', [
        idempotencyKey,
      ])
      if (!row) throw new Error('inquiry not stored')
      return row
    }
    for (const path of ['/products/pd-22', '/zh-CN/products/pd-22/']) {
      const inquiry = await ask(path)
      expect(inquiry.viewed, path).toEqual([product.id])
      const { draft } = await generateMerchantInquiryBilingualDraft(db, owner, inquiry.id, { uiLocale: 'en' })
      expect(draft.body).toContain(BEFORE.cartonDimensionsMm)
    }
    for (const path of ['/', '/products', '/products/no-such-page']) expect((await ask(path)).viewed, path).toEqual([])

    const saved = await save(owner, product.id, AFTER)
    expect(saved).toMatchObject({ tradePackaging: AFTER, tradeConfirmed: BEFORE })
    const listed = (await (await listProducts(request('/api/merchant/products', 'GET'))).json()) as { products: Record<string, unknown>[] }
    expect(listed.products).toEqual([
      expect.objectContaining({ tradePackaging: expect.objectContaining(AFTER), tradeConfirmed: expect.objectContaining(BEFORE) }),
    ])
    await publish()
    await expectPublic(BEFORE)

    await confirmAll(owner)
    await publish()
    await expectPublic(AFTER)
    for (const path of ['/products/pd-22', '/zh-CN/products/pd-22']) {
      const values = Object.values(await read(path)).join(' | ')
      for (const old of [BEFORE.cartonDimensionsMm, `${BEFORE.grossWeightKg} kg`]) expect(values).not.toContain(old)
    }
    // confirming the new value retired the old one, and the other workspace is as it was
    const statuses = (await factsOf(tenantId)).filter((f) => f.key === 'moq').map((f) => [f.value, f.status])
    expect(statuses).toEqual([
      ['250', 'CONFIRMED'],
      ['200', 'SUPERSEDED'],
    ])
    expect(await factsOf(otherTenantId)).toEqual(theirFacts)
  } finally {
    await fixture.close()
  }
}, 120_000)
