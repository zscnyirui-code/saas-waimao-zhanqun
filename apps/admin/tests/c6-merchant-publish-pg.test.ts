// C6-MERCHANT-PUBLISH-PG（C6-01 / C6-04 / C6-05 / C6-07）：
// 全迁移隔离库中，合成商户重开已保存草稿与已确认商品：
//   1) C3 预检（publishAction）仅校验不发布、不改数据库当前指针与边缘 Worker 买家内容；
//   2) 未获 site.publish 授权的成员被拒绝；获授权成员显式发布（publishReleaseAction）走 #911 publishSiteReleaseInDb；
//   3) 质检拒绝时在 PostgreSQL 保留 FAILED 版本与质检报告（含阻断项），当前指针与买家站点仍为旧版；
//   4) 通过后核对发布编号、质检编号、site.current_release_id、edge_route.release_id、edgeKv 与 Worker 的商品详情、目录、搜索均对应同一版本；
//   5) 另一商户的发布指针、路由与买家站点内容全程隔离不变。
import { createHash, randomUUID } from 'node:crypto'
import type { EdgeKvAdapter } from '@platform/adapters'
import type { TrustLevel } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { readMerchantProductCopy } from '@platform/db-repositories/merchant-product-copy'
import { readMerchantProductDetail } from '@platform/db-repositories/merchant-product-detail'
import type { SearchIndexDocument } from '@platform/renderer'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { GET as getReleaseQaReportRoute } from '../src/app/api/releases/[releaseId]/qa-report/route'
import { publishAction, publishReleaseAction, saveDraftAction } from '../src/app/editor/actions'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import { readReleaseQaReport } from '../src/server/release-qa-report'
import type { AdminSession } from '../src/server/session'

interface RegisteredStorefrontTarget {
  readonly siteEngine: {
    validatePlatformSubdomain(label: string): { readonly allowed: boolean; readonly normalizedLabel: string; readonly reasonCode?: string }
    allocatePlatformSubdomain(tenantId: string, label: string): string
    publishStaticRelease(input: {
      tenantId: string
      releaseId: string
      trustLevel: TrustLevel
      servingState?: 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE'
      redirectMap?: Readonly<Record<string, string>>
      files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>
    }): Promise<{ storagePrefix: string }>
  }
  readonly edgeKv?: Pick<EdgeKvAdapter, 'putRoute'>
  readonly now?: () => Date
}

const globalStorefront = globalThis as unknown as { __platformStorefrontTarget?: RegisteredStorefrontTarget | null }

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const NOW_ISO = '2026-12-14T06:00:00.000Z'
const now = () => new Date(NOW_ISO)

const TENANT_A = 'c6a10000-0000-4000-8000-000000000001'
const SITE_A = 'c6a10000-0000-4000-8000-000000000002'
const OWNER_A = 'c6a10000-0000-4000-8000-000000000010'
const EDITOR_A = 'c6a10000-0000-4000-8000-000000000011'
const EDITOR_A_MEMBERSHIP = 'c6a10000-0000-4000-8000-000000000012'
const SALES_A = 'c6a10000-0000-4000-8000-000000000013'

const TENANT_B = 'c6b20000-0000-4000-8000-000000000001'
const SITE_B = 'c6b20000-0000-4000-8000-000000000002'
const OWNER_B = 'c6b20000-0000-4000-8000-000000000010'

const sha256Hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

function buildHomePage(title: string, companyStaffFactId: string): PageData {
  return {
    root: { props: { title, description: `${title} official export manufacturing site.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'home-hero-1',
          _v: 1,
          headline: title,
          subheadline: 'Factory-direct OEM and project supply.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-1',
          _v: 1,
          title: 'Factory Scale',
          items: [{ label: 'Team Size', value: { $fact: companyStaffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-home-1',
          _v: 1,
          title: 'Request Export Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We use your contact details solely to reply to this inquiry.',
          successMessage: 'Thank you. Your inquiry was submitted.',
        },
      },
    ],
  }
}

describe('C6-MERCHANT-PUBLISH-PG — 全迁移隔离库商户显式发布、质检报告保留与买家同版本读回', () => {
  let fixture: TestDb
  let db: Db
  let runtime: ReturnType<typeof createPlatformBackendRuntime>
  let worker: ReturnType<typeof createStorefrontWorker>
  let outboundFetch: ReturnType<typeof vi.fn>
  let hostA = ''
  let hostB = ''

  let productA1Id = ''
  let productADraftId = ''
  let productB1Id = ''
  let homePageAId = ''
  let staffFactA1Id = ''
  let efficacyFactA1Id = ''
  let moqFactA1Id = ''

  let tenantBLiveReleaseId = ''
  let tenantBSnapshot = { catalogHtml: '', detailHtml: '', searchJson: '' }

  function actAs(tenantId: string, userId: string): AdminSession {
    const next = { tenantId, userId }
    sessionRef.current = next
    return next
  }

  async function querySiteDbTruth(siteId: string, hostname: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const site = (await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [siteId])).rows[0]
      const route = (
        await tx.query<{ release_id: string | null; site_status: string }>('SELECT release_id, site_status FROM edge_route WHERE hostname = $1', [hostname])
      ).rows[0]
      const releases = (
        await tx.query<{ id: string; status: string; qa_report_id: string | null; spec_version_id: string }>(
          'SELECT id, status, qa_report_id, spec_version_id FROM site_release WHERE site_id = $1::uuid ORDER BY created_at ASC, id ASC',
          [siteId],
        )
      ).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        edgeRouteReleaseId: route?.release_id ?? null,
        releases,
      }
    })
  }

  async function fetchWorkerText(hostname: string, pathname: string, expectedStatus = 200, expectedMime?: string): Promise<string> {
    const res = await worker.fetch(new Request(`https://${hostname}${pathname}`))
    expect(res.status, `${hostname}${pathname}`).toBe(expectedStatus)
    if (expectedMime) {
      expect(res.headers.get('content-type') ?? '', `${hostname}${pathname}`).toContain(expectedMime)
    }
    return res.text()
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    outboundFetch = vi.fn(() => {
      throw new Error('Outbound network requests must not be called in local sandbox publish verification')
    })
    vi.stubGlobal('fetch', outboundFetch)

    const files = loadMigrations()
    fixture = await createTestDb({ engine: 'pglite', files, cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    runtime = createPlatformBackendRuntime({ now })
    expect([runtime.adapters.storage.impl, runtime.adapters.edgeKv.impl]).toEqual(['builtin', 'builtin'])
    worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })

    hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'merchant-alpha-lamp')
    hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'merchant-beta-kettle')

    globalStorefront.__platformStorefrontTarget = {
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
      now,
    }

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'merchant-alpha-lamp', 'Alpha Lamp Manufacturing Sdn Bhd', '甲灯具制造', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'merchant-beta-kettle', 'Beta Kettle Appliances Co Ltd', '乙电水壶电器', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner-a@alpha-lamp.test', 'Alpha Owner'),
           ($2::uuid, 'editor-a@alpha-lamp.test', 'Alpha Editor'),
           ($3::uuid, 'sales-a@alpha-lamp.test', 'Alpha Sales'),
           ($4::uuid, 'owner-b@beta-kettle.test', 'Beta Owner')`,
        [OWNER_A, EDITOR_A, SALES_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($4::uuid, $2::uuid, $5::uuid, 'EDITOR', 'ACTIVE'),
           ($6::uuid, $2::uuid, $7::uuid, 'SALES', 'ACTIVE'),
           ($8::uuid, $9::uuid, $10::uuid, 'OWNER', 'ACTIVE')`,
        [randomUUID(), TENANT_A, OWNER_A, EDITOR_A_MEMBERSHIP, EDITOR_A, randomUUID(), SALES_A, randomUUID(), TENANT_B, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($3::uuid, $4::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B],
      )
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES
           ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY'),
           ($4, $5::uuid, $6::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [hostA, TENANT_A, SITE_A, hostB, TENANT_B, SITE_B],
      )
    })

    const repos = createPgDatabaseRepositories(db)
    const ext = createExtendedPgRepositories(db)

    // 1. 为对照商户 B 写入已确认商品与首页草稿，并完成初始显式发布
    const staffDraftB = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 95 },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: staffDraftB.id })

    const productB1 = await ext.upsertProductInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      sku: 'BET-KT-18',
      modelNo: 'KT-18',
      nameZh: '商用不锈钢电水壶 1.8L',
      slug: 'kettle-k18',
      status: 'ACTIVE',
    })
    productB1Id = productB1.id

    await db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', 'Commercial Kettle KT-18', 'Double-wall hotel hospitality kettle.', ARRAY['304 stainless steel'], ARRAY['Hotels'], 'USER', $3::uuid)`,
        [TENANT_B, productB1.id, OWNER_B],
      )
    })

    const moqDraftB = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'PRODUCT',
      subjectId: productB1.id,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 300, unit: 'pcs' },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: moqDraftB.id })

    const homeB = buildHomePage('Beta Kettle Official', staffDraftB.id)
    await createHomeDraft(db, { tenantId: TENANT_B, userId: OWNER_B }, SITE_B, 'en', homeB)

    // 2. 为目标商户 A 写入已确认商品（ACTIVE）、未确认草稿商品（DRAFT）、已确认事实，并保存首页草稿后退出原会话
    const staffDraftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 180 },
    })
    await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: staffDraftA.id })
    staffFactA1Id = staffDraftA.id

    const assetA = await ext.insertAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      kind: 'IMAGE',
      origin: 'UPLOADED',
      storageKey: 'tenants/alpha-lamp/hb-240w-main.webp',
      mimeType: 'image/webp',
      sizeBytes: 38_400,
      sha256: sha256Hex('hb-240w-main'),
      isFactualDepiction: true,
    })

    const productA1 = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      sku: 'ALP-HB-240',
      modelNo: 'HB-240W',
      nameZh: '工业高棚灯 240W',
      slug: 'hb-240w-pro',
      status: 'ACTIVE',
    })
    productA1Id = productA1.id
    await ext.bindProductAssetInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      productId: productA1.id,
      assetId: assetA.id,
      role: 'MAIN',
    })

    const productADraft = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      sku: 'ALP-PROTO-999',
      modelNo: 'PROTO-999',
      nameZh: '未上架工程样机',
      slug: 'draft-proto-999',
      status: 'DRAFT',
    })
    productADraftId = productADraft.id

    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES
           ($1::uuid, $2::uuid, 'en', 'Industrial High Bay HB-240W', 'Warehouse LED high bay luminaire.', ARRAY['IP65 sealed housing'], ARRAY['Logistics warehouses'], 'USER', $3::uuid),
           ($1::uuid, $2::uuid, 'zh-CN', '工业高棚灯 HB-240W', '仓储厂房高光效 LED 高棚灯。', ARRAY['IP65 防护机身'], ARRAY['物流仓储'], 'USER', $3::uuid),
           ($1::uuid, $4::uuid, 'en', 'Unconfirmed Prototype PROTO-999', 'Internal draft product never published.', ARRAY['Internal'], ARRAY['Lab'], 'USER', $3::uuid)`,
        [TENANT_A, productA1.id, OWNER_A, productADraft.id],
      )
    })

    const effDraftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productA1.id,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 170, unit: 'lm/W' },
    })
    const moqDraftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productA1.id,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 100, unit: 'pcs' },
    })
    efficacyFactA1Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftA.id })).confirmed.id
    moqFactA1Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: moqDraftA.id })).confirmed.id

    // 未确认候选事实（主体为同一商品）：不得混入线上发布产物，也不得误阻断未引用它的发布
    await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productA1.id,
      attributeKey: 'beam_angle',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 90, unit: 'deg' },
    })

    const initialHomeA = buildHomePage('Alpha Lamp Initial Draft', staffFactA1Id)
    const createdHomeA = await createHomeDraft(db, { tenantId: TENANT_A, userId: OWNER_A }, SITE_A, 'en', initialHomeA)
    homePageAId = createdHomeA.pageId

    // 编辑成员修改并保存首页草稿（v2），随后清空内存会话，后续用例一律从数据库重开
    actAs(TENANT_A, EDITOR_A)
    const savedHomeA = buildHomePage('Alpha Lamp Saved v1', staffFactA1Id)
    const saveRes = await saveDraftAction(homePageAId, 'en', 1, savedHomeA)
    expect(saveRes).toEqual({ ok: true, draftVersion: 2 })
    sessionRef.current = null
  }, 120_000)

  afterAll(async () => {
    globalStorefront.__platformStorefrontTarget = null
    sessionRef.current = null
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await fixture?.close()
  })

  it('1. 对照商户 B 先行显式发布上线，建立独立基准快照', async () => {
    const ownerBSession = actAs(TENANT_B, OWNER_B)
    const reopenedB = await loadHomeDraft(db, ownerBSession, 'en')
    expect(reopenedB.status).toBe('ok')
    if (reopenedB.status !== 'ok' || !reopenedB.page) throw new Error('expected saved home draft for tenant B')

    const pubB = await publishReleaseAction(reopenedB.page, 'en')
    expect(pubB.ok).toBe(true)
    if (!pubB.ok) throw new Error('expected tenant B publish to succeed')
    const pubBReceipt = pubB as typeof pubB & { qaReportId?: string | null }
    expect(pubBReceipt.qaReportId).toBeTruthy()
    tenantBLiveReleaseId = pubB.releaseId

    const truthB = await querySiteDbTruth(SITE_B, hostB)
    expect(truthB.currentReleaseId).toBe(tenantBLiveReleaseId)
    expect(truthB.edgeRouteReleaseId).toBe(tenantBLiveReleaseId)
    expect(await runtime.adapters.edgeKv.resolveHost(hostB)).toMatchObject({
      tenantId: TENANT_B,
      releaseId: tenantBLiveReleaseId,
    })

    const catalogHtml = await fetchWorkerText(hostB, '/products', 200, 'text/html')
    const detailHtml = await fetchWorkerText(hostB, '/products/kettle-k18', 200, 'text/html')
    const searchJson = await fetchWorkerText(hostB, '/search-index.en.json', 200, 'application/json')
    expect(catalogHtml).toContain('Commercial Kettle KT-18')
    expect(detailHtml).toContain('300 pcs')
    expect(searchJson).toContain('Commercial Kettle KT-18')
    tenantBSnapshot = { catalogHtml, detailHtml, searchJson }
  })

  it('2. 重开已保存草稿与已确认商品：C3 预检不发布；未获授权成员显式发布被拒；获授权成员显式发布后数据库与 Worker 详情/目录/搜索同版一致', async () => {
    // 新会话重开商户 A 已保存草稿与已确认商品
    const editorSession = actAs(TENANT_A, EDITOR_A)
    const reopenedDraft = await loadHomeDraft(db, editorSession, 'en')
    expect(reopenedDraft.status).toBe('ok')
    if (reopenedDraft.status !== 'ok' || !reopenedDraft.page) throw new Error('expected saved draft for tenant A')
    expect(reopenedDraft.draftVersion).toBe(2)
    expect(reopenedDraft.page.root.props.title).toBe('Alpha Lamp Saved v1')

    const reopenedProduct = await readMerchantProductDetail(db, editorSession, productA1Id)
    expect(reopenedProduct).toMatchObject({
      id: productA1Id,
      sku: 'ALP-HB-240',
      modelNo: 'HB-240W',
      slug: 'hb-240w-pro',
      status: 'ACTIVE',
    })
    const reopenedCopy = await readMerchantProductCopy(db, editorSession, productA1Id, 'en')
    expect(reopenedCopy?.title).toBe('Industrial High Bay HB-240W')
    const draftOnlyProduct = await readMerchantProductDetail(db, editorSession, productADraftId)
    expect(draftOnlyProduct.status).toBe('DRAFT')

    // C3 预检（publishAction）：返回 { ok: true }，绝不写 site_release、不切指针、不上线买家页
    expect(await publishAction(reopenedDraft.page, 'en')).toEqual({ ok: true })
    const afterPrecheck = await querySiteDbTruth(SITE_A, hostA)
    expect(afterPrecheck.currentReleaseId).toBeNull()
    expect(afterPrecheck.edgeRouteReleaseId).toBeNull()
    expect(afterPrecheck.releases).toHaveLength(0)
    expect(await runtime.adapters.edgeKv.resolveHost(hostA)).toBeNull()
    await fetchWorkerText(hostA, '/products', 404)

    // 未获 site.publish 授权的 EDITOR 与 SALES 显式发布均被拒绝，且数据库与买家端零变更
    const deniedEditor = await publishReleaseAction(reopenedDraft.page, 'en')
    expect(deniedEditor).toMatchObject({ ok: false, code: 'forbidden' })

    actAs(TENANT_A, SALES_A)
    const deniedSales = await publishReleaseAction(reopenedDraft.page, 'en')
    expect(deniedSales).toMatchObject({ ok: false, code: 'forbidden' })
    expect((await querySiteDbTruth(SITE_A, hostA)).releases).toHaveLength(0)

    // OWNER 为 EDITOR 授予 site.publish 单独授权，再由获授权 EDITOR 另行显式发布
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
         VALUES ($1::uuid, $2::uuid, 'site.publish', $3::uuid)`,
        [TENANT_A, EDITOR_A_MEMBERSHIP, OWNER_A],
      )
    })

    actAs(TENANT_A, EDITOR_A)
    const v1 = await publishReleaseAction(reopenedDraft.page, 'en')
    expect(v1.ok).toBe(true)
    if (!v1.ok) throw new Error('expected authorized editor publish v1 to succeed')
    const v1Receipt = v1 as typeof v1 & { qaReportId?: string | null }
    expect(v1.status).toBe('LIVE')
    expect(v1Receipt.qaReportId).toBeTruthy()

    // 核对发布编号、质检编号、site.current_release_id、edge_route.release_id 与 edgeKv 全部指向同一版本
    const truthV1 = await querySiteDbTruth(SITE_A, hostA)
    expect(truthV1.currentReleaseId).toBe(v1.releaseId)
    expect(truthV1.edgeRouteReleaseId).toBe(v1.releaseId)
    expect(truthV1.releases).toEqual([
      {
        id: v1.releaseId,
        status: 'LIVE',
        qa_report_id: v1Receipt.qaReportId,
        spec_version_id: v1.specVersionId,
      },
    ])

    const qaRes = await getReleaseQaReportRoute(new Request(`http://admin.local/api/releases/${v1.releaseId}/qa-report`), {
      params: Promise.resolve({ releaseId: v1.releaseId }),
    })
    expect(qaRes.status).toBe(200)
    const qaBody = (await qaRes.json()) as Awaited<ReturnType<typeof readReleaseQaReport>>
    expect(qaBody.releaseId).toBe(v1.releaseId)
    expect(qaBody.report).toMatchObject({
      id: v1Receipt.qaReportId,
      source: 'BOUND',
      status: 'PASSED',
      blockingCount: 0,
    })

    const kvRouteA = await runtime.adapters.edgeKv.resolveHost(hostA)
    expect(kvRouteA).toMatchObject({
      tenantId: TENANT_A,
      releaseId: v1.releaseId,
    })

    // 核对 Worker 上的首页、商品目录、商品详情与搜索索引全部出自同一 v1 发布产物，且不含 DRAFT 商品或商户 B 商品
    const homeHtml = await fetchWorkerText(hostA, '/', 200, 'text/html')
    expect(homeHtml).toContain('Alpha Lamp Saved v1')
    expect(homeHtml).toContain('180')

    const catalogHtml = await fetchWorkerText(hostA, '/products', 200, 'text/html')
    expect(catalogHtml).toContain('Industrial High Bay HB-240W')
    expect(catalogHtml).toContain('/products/hb-240w-pro')
    expect(catalogHtml).not.toContain('PROTO-999')
    expect(catalogHtml).not.toContain('KT-18')

    const detailHtml = await fetchWorkerText(hostA, '/products/hb-240w-pro', 200, 'text/html')
    expect(detailHtml).toContain('Industrial High Bay HB-240W')
    expect(detailHtml).toContain('170 lm/W')
    expect(detailHtml).toContain('100 pcs')
    expect(detailHtml).not.toContain('90 deg')
    await fetchWorkerText(hostA, '/products/draft-proto-999', 404)

    const searchRaw = await fetchWorkerText(hostA, '/search-index.en.json', 200, 'application/json')
    const searchDocs = JSON.parse(searchRaw) as SearchIndexDocument[]
    const detailSearchDoc = searchDocs.find((d) => d.route === '/products/hb-240w-pro')
    expect(detailSearchDoc).toBeDefined()
    expect(detailSearchDoc?.title).toContain('Industrial High Bay HB-240W')
    expect(detailSearchDoc?.excerpt).toContain('170 lm/W')
    expect(detailSearchDoc?.excerpt).toContain('100 pcs')
    expect(searchRaw).not.toContain('PROTO-999')
    expect(searchRaw).not.toContain('KT-18')
  })

  it('3. 质检拒绝保留 FAILED 版本与质检报告，当前指针与买家内容仍为旧版；修复后二次发布切到新版，另一商户全程不变', async () => {
    const repos = createPgDatabaseRepositories(db)
    const truthBefore = await querySiteDbTruth(SITE_A, hostA)
    const v1ReleaseId = truthBefore.currentReleaseId
    if (!v1ReleaseId) throw new Error('expected v1 release to be live')

    const v1CatalogHtml = await fetchWorkerText(hostA, '/products', 200, 'text/html')
    const v1DetailHtml = await fetchWorkerText(hostA, '/products/hb-240w-pro', 200, 'text/html')
    const v1SearchRaw = await fetchWorkerText(hostA, '/search-index.en.json', 200, 'application/json')

    // 确认新的公司人数事实（260），使已保存首页草稿绑定的旧事实 staffFactA1Id 变为 SUPERSEDED
    const staffDraftA2 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 260 },
    })
    const staffFactA2Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: staffDraftA2.id })).confirmed.id

    // 获授权成员重开尚未重绑事实的已保存草稿并发起显式发布 -> 质检阻断，但保留 FAILED 版本与质检报告
    const editorSession = actAs(TENANT_A, EDITOR_A)
    const staleDraft = await loadHomeDraft(db, editorSession, 'en')
    if (staleDraft.status !== 'ok' || !staleDraft.page) throw new Error('expected saved draft')

    const blocked = await publishReleaseAction(staleDraft.page, 'en')
    expect(blocked.ok).toBe(false)
    if (blocked.ok || blocked.code !== 'validation_failed') throw new Error('expected QA blocker on superseded fact')
    expect(blocked.issues.some((msg) => msg.includes(staffFactA1Id))).toBe(true)

    const blockedReceipt = blocked as typeof blocked & { releaseId?: string; qaReportId?: string }
    expect(blockedReceipt.releaseId).toBeTruthy()
    expect(blockedReceipt.qaReportId).toBeTruthy()

    const truthAfterBlocked = await querySiteDbTruth(SITE_A, hostA)
    expect(truthAfterBlocked.currentReleaseId).toBe(v1ReleaseId)
    expect(truthAfterBlocked.edgeRouteReleaseId).toBe(v1ReleaseId)
    const failedRow = truthAfterBlocked.releases.find((r) => r.id === blockedReceipt.releaseId)
    expect(failedRow).toMatchObject({
      id: blockedReceipt.releaseId,
      status: 'FAILED',
      qa_report_id: blockedReceipt.qaReportId,
    })

    const failedQa = await readReleaseQaReport(db, editorSession, blockedReceipt.releaseId ?? '')
    expect(failedQa.report).toMatchObject({
      id: blockedReceipt.qaReportId,
      source: 'BOUND',
      status: 'FAILED',
      blockingCount: 1,
    })
    expect(failedQa.report?.findings[0]).toMatchObject({
      severity: 'BLOCKER',
      code: 'unconfirmed_fact',
    })

    // 买家端路由与详情、目录、搜索内容仍为旧版 v1
    expect(await runtime.adapters.edgeKv.resolveHost(hostA)).toMatchObject({
      tenantId: TENANT_A,
      releaseId: v1ReleaseId,
    })
    expect(await fetchWorkerText(hostA, '/products', 200, 'text/html')).toBe(v1CatalogHtml)
    expect(await fetchWorkerText(hostA, '/products/hb-240w-pro', 200, 'text/html')).toBe(v1DetailHtml)
    expect(await fetchWorkerText(hostA, '/search-index.en.json', 200, 'application/json')).toBe(v1SearchRaw)

    // 更新商品已确认光效事实（170 -> 195 lm/W），重绑首页草稿并入库保存；先验预检不切版，再显式发布切到 v2
    const effDraftA2 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productA1Id,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 195, unit: 'lm/W' },
    })
    const confirmEff2 = await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftA2.id })
    expect(confirmEff2.supersededFactId).toBe(efficacyFactA1Id)
    expect(moqFactA1Id).toBeTruthy()

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const reboundHome = buildHomePage('Alpha Lamp Saved v2', staffFactA2Id)
      await tx.query('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2::uuid', [
        JSON.stringify({ schemaVersion: 1, locales: { en: reboundHome } }),
        homePageAId,
      ])
    })

    const reopenedV2 = await loadHomeDraft(db, editorSession, 'en')
    if (reopenedV2.status !== 'ok' || !reopenedV2.page) throw new Error('expected rebound v2 draft')
    expect(await publishAction(reopenedV2.page, 'en')).toEqual({ ok: true })
    expect(await runtime.adapters.edgeKv.resolveHost(hostA)).toMatchObject({ releaseId: v1ReleaseId })
    expect(await fetchWorkerText(hostA, '/products/hb-240w-pro', 200, 'text/html')).toBe(v1DetailHtml)

    const v2 = await publishReleaseAction(reopenedV2.page, 'en')
    expect(v2.ok).toBe(true)
    if (!v2.ok) throw new Error('expected v2 publish to succeed')
    const v2Receipt = v2 as typeof v2 & { qaReportId?: string | null }
    expect(v2.releaseId).not.toBe(v1ReleaseId)
    expect(v2Receipt.qaReportId).toBeTruthy()
    expect(v2Receipt.qaReportId).not.toBe(blockedReceipt.qaReportId)

    const truthV2 = await querySiteDbTruth(SITE_A, hostA)
    expect(truthV2.currentReleaseId).toBe(v2.releaseId)
    expect(truthV2.edgeRouteReleaseId).toBe(v2.releaseId)
    expect(truthV2.releases.find((r) => r.id === v1ReleaseId)?.status).toBe('SUPERSEDED')
    expect(truthV2.releases.find((r) => r.id === v2.releaseId)?.status).toBe('LIVE')
    expect(await runtime.adapters.edgeKv.resolveHost(hostA)).toMatchObject({
      tenantId: TENANT_A,
      releaseId: v2.releaseId,
    })

    const v2CatalogHtml = await fetchWorkerText(hostA, '/products', 200, 'text/html')
    const v2DetailHtml = await fetchWorkerText(hostA, '/products/hb-240w-pro', 200, 'text/html')
    const v2SearchRaw = await fetchWorkerText(hostA, '/search-index.en.json', 200, 'application/json')
    expect(v2CatalogHtml).toContain('195 lm/W')
    expect(v2DetailHtml).toContain('195 lm/W')
    expect(v2DetailHtml).not.toContain('170 lm/W')
    expect(v2SearchRaw).toContain('195 lm/W')
    expect(v2SearchRaw).not.toContain('170 lm/W')

    // 跨租户核验：商户 B 的当前指针、边缘路由、买家详情/目录/搜索内容全程丝毫未变，且跨租户读报告被拒
    const truthB = await querySiteDbTruth(SITE_B, hostB)
    expect(truthB.currentReleaseId).toBe(tenantBLiveReleaseId)
    expect(truthB.edgeRouteReleaseId).toBe(tenantBLiveReleaseId)
    expect(await runtime.adapters.edgeKv.resolveHost(hostB)).toMatchObject({
      tenantId: TENANT_B,
      releaseId: tenantBLiveReleaseId,
    })
    expect(await fetchWorkerText(hostB, '/products', 200, 'text/html')).toBe(tenantBSnapshot.catalogHtml)
    expect(await fetchWorkerText(hostB, '/products/kettle-k18', 200, 'text/html')).toBe(tenantBSnapshot.detailHtml)
    expect(await fetchWorkerText(hostB, '/search-index.en.json', 200, 'application/json')).toBe(tenantBSnapshot.searchJson)

    await expect(readMerchantProductDetail(db, editorSession, productB1Id)).rejects.toMatchObject({ code: 'not_found' })
    const ownerBSession = actAs(TENANT_B, OWNER_B)
    await expect(readReleaseQaReport(db, ownerBSession, v2.releaseId)).rejects.toMatchObject({ code: 'not_found' })
    await expect(readMerchantProductDetail(db, ownerBSession, productA1Id)).rejects.toMatchObject({ code: 'not_found' })
    expect(outboundFetch).not.toHaveBeenCalled()
  })
})
