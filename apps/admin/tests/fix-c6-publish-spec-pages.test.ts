// FIX-C6-PUBLISH-SPEC-PAGES (C6-04 / C6-05 / I3-05):
// 正式发布落库 site_spec_version.spec.pages 仅保存商户已入库的真实页面草稿快照（绝不混入编译期兜底合成的 auto-404-body 等合规页），
// 同时保留上架商品事实引用供 1013 受控发布质检扫描，并保持静态站点编译切流（首页、合规页、404 页与商品页）完整可用。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget } from '@/server/editor-publish'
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

function buildHome(headline: string): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core blocks')
  return {
    root: { props: { title: 'Precision Luminaires' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero-1', headline } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inq-1', title: 'Request Quote' } },
    ],
  }
}

it('site_spec_version.spec.pages 仅保存商户真实草稿页（不混入 auto-404-body 兜底页），同时保留商品事实质检与买家静态编译', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('No external network calls allowed')
  })
  vi.stubGlobal('fetch', network)

  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(fixture.appDriver, 'admin')
    const ops = createEntryDb(fixture.appDriver, 'ops')
    getDbMock.mockResolvedValue(db)

    const now = () => new Date('2026-12-14T09:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
      now,
    })

    const tenantId = randomUUID()
    const siteId = randomUUID()
    const ownerId = randomUUID()
    const staffId = randomUUID()
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'pure-spec-lamps')

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1, 'owner@pure-spec.test', 'Owner'), ($2, 'ops@pure-spec.test', 'Ops')`,
        [ownerId, staffId],
      )
      await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'OPERATIONS')", [staffId])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'pure-spec-lamps', 'Pure Spec Lamps Ltd', '纯净快照灯具', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [tenantId, ownerId])
      await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })

    const homeDoc = buildHome('Pure Spec Export Lighting')
    const { pageId } = await createHomeDraft(db, { tenantId, userId: ownerId }, siteId, 'en', homeDoc)
    sessionMock.mockResolvedValue({ tenantId, userId: ownerId })

    // 1) 无商品时发布：site_spec_version.spec->'pages' 仅含该条真实首页草稿，不含任何合成合规页，但编译后买家站首页与 404 页均正常可用
    const pub1 = await publishReleaseAction(toPuckData(homeDoc), 'en')
    if (!pub1.ok) throw new Error(`Expected publish v1 ok, got ${pub1.code}`)

    await ops.asPlatform({ staffId, tenantId, reason: 'Verify pure authored pages in site_spec_version' }, async (tx) => {
      const specs = await tx.query<{ id: string; version: number; pages: unknown; raw_spec: Record<string, unknown> }>(
        "SELECT id, version, spec->'pages' AS pages, spec AS raw_spec FROM site_spec_version WHERE site_id = $1 ORDER BY version",
        [siteId],
      )
      expect(specs.rows).toHaveLength(1)
      expect(specs.rows[0]).toMatchObject({
        id: pub1.specVersionId,
        version: 1,
        pages: [{ id: pageId, route: '/', locale: 'en', document: homeDoc }],
      })
      expect(JSON.stringify(specs.rows[0]?.pages)).not.toContain('auto-404-body')
      expect(specs.rows[0]?.raw_spec.catalogPages).toBeUndefined()
    })

    const homeRes = await worker.fetch(new Request(`https://${host}/`))
    expect(homeRes.status).toBe(200)
    expect(await homeRes.text()).toContain('Pure Spec Export Lighting')
    const missingRes = await worker.fetch(new Request(`https://${host}/missing-route`))
    expect(missingRes.status).toBe(404)

    // 2) 新增 ACTIVE 上架商品及已确认商品事实后重发：spec->'pages' 仍仅含商户真实草稿页，商品事实经 catalogPages 纳入快照并编译上线
    const repos = createPgDatabaseRepositories(db)
    const ext = createExtendedPgRepositories(db)
    const prod = await ext.upsertProductInDb({
      tenantId,
      userId: ownerId,
      sku: 'PS-100W',
      modelNo: 'PS-100',
      nameZh: '100W 工矿灯',
      slug: 'ps-100w',
      status: 'ACTIVE',
    })
    await db.asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', 'PS-100W Industrial High Bay', 'Verified high efficacy industrial luminaire.', ARRAY['150 lm/W'], ARRAY['Warehouse'], 'USER', $3::uuid)`,
        [tenantId, prod.id, ownerId],
      )
    })
    const prodFact = await repos.createDraftFactInDb({
      tenantId,
      userId: ownerId,
      subjectType: 'PRODUCT',
      subjectId: prod.id,
      attributeKey: 'wattage',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 100, unit: 'W' },
    })
    await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: prodFact.id })

    const homeDocV2 = buildHome('Pure Spec Export Lighting V2')
    const pub2 = await publishReleaseAction(toPuckData(homeDocV2), 'en')
    if (!pub2.ok) throw new Error(`Expected publish v2 ok, got ${pub2.code}`)

    await ops.asPlatform({ staffId, tenantId, reason: 'Verify v2 pure authored pages with catalogPages fact refs' }, async (tx) => {
      const specs = await tx.query<{ id: string; version: number; pages: unknown; raw_spec: Record<string, unknown> }>(
        "SELECT id, version, spec->'pages' AS pages, spec AS raw_spec FROM site_spec_version WHERE site_id = $1 AND version = 2",
        [siteId],
      )
      expect(specs.rows).toHaveLength(1)
      expect(specs.rows[0]).toMatchObject({
        id: pub2.specVersionId,
        version: 2,
        pages: [{ id: pageId, route: '/', locale: 'en', document: homeDocV2 }],
      })
      expect(JSON.stringify(specs.rows[0]?.pages)).not.toContain('auto-404-body')
      expect(JSON.stringify(specs.rows[0]?.raw_spec.catalogPages)).toContain(prodFact.id)
    })

    const detailRes = await worker.fetch(new Request(`https://${host}/products/ps-100w`))
    expect(detailRes.status).toBe(200)
    expect(await detailRes.text()).toContain('PS-100W Industrial High Bay')
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 60_000)
