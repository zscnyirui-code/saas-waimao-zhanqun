// Batch 34: selling points and applications stand on the public product page, per language, on the same page document
// as the description.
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

async function publishWith(points: { en: string; zh: string }) {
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
      await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })

    const homeDoc = buildHome('Neutral Lighting')
    await createHomeDraft(db, { tenantId, userId: ownerId }, siteId, 'en', homeDoc)
    sessionMock.mockResolvedValue({ tenantId, userId: ownerId })
    const prod = await createExtendedPgRepositories(db).upsertProductInDb({
      tenantId,
      userId: ownerId,
      sku: 'PS-A',
      modelNo: 'PS-A',
      nameZh: '工矿灯',
      slug: 'ps-a',
      status: 'ACTIVE',
    })
    await db.asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', 'PS High Bay', 'A warehouse luminaire.', ARRAY[$4], ARRAY['Logistics warehouses'], 'USER', $3::uuid),
                ($1::uuid, $2::uuid, 'zh-CN', '高棚灯', '仓库照明灯具。', ARRAY[$5], ARRAY['物流仓库'], 'USER', $3::uuid)`,
        [tenantId, prod.id, ownerId, points.en, points.zh],
      )
    })
    const published = await publishReleaseAction(toPuckData(homeDoc), 'en')
    const page = async (path: string) => (await worker.fetch(new Request(`https://${host}${path}`))).text()
    return { published, en: published.ok ? await page('/products/ps-a') : '', zh: published.ok ? await page('/zh-CN/products/ps-a') : '' }
  } finally {
    await fixture.close()
  }
}

it('shows each language its own selling points and applications', async () => {
  const { published, en, zh } = await publishWith({ en: 'Sealed aluminium housing', zh: '密封铝合金外壳' })
  expect(published).toMatchObject({ ok: true })
  for (const text of ['Selling points', 'Sealed aluminium housing', 'Applications', 'Logistics warehouses']) expect(en).toContain(text)
  for (const text of ['产品卖点', '密封铝合金外壳', '应用场景', '物流仓库']) expect(zh).toContain(text)
  expect(zh).not.toContain('Sealed aluminium housing')
}, 90_000)
