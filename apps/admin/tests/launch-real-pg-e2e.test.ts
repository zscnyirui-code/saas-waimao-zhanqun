// LAUNCH-REAL-PG-E2E（上线 P0 真库双主链路端到端验收锁测，覆盖 PGlite 与隔离 PG 18.7）：
// 1) 主链路 ①②：商户建站与已确认事实 -> 显式发布 V1/V2 同版上线 -> 买家站 Worker 目录/详情/搜索同版读回 + 跨租户隔离；
// 2) 主链路 ③：同版已发布买家站提交表单询盘（并发同键幂等、防伪造租户）-> edge 入口（app_public 只写）直连 acceptPublicInquiryInDb
//    （零写内存 Store）-> 商户收件箱真库读回、自动分单与受控回复草稿闭环（未审批不自动外发、跨租户拒绝）+ 页脚举报 /_api/report 闭环；
// 全部租户、商品与买家载荷均为合成夹具，零外网调用、零真实发信。

import type { TenantContext } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { autoAssignInquiryInDb } from '../../../packages/db-repositories/src/inquiry-auto-assignment.ts'
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { saveOwnManualDraftInDb } from '../../../packages/db-repositories/src/own-manual-draft.ts'
import { getLatestOwnReplyDeliveryInDb } from '../../../packages/db-repositories/src/own-reply-delivery.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { configureStorefrontPublishTarget, runPublishRelease } from '../src/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const NOW_ISO = '2026-12-14T20:00:00.000Z'
const fixedNow = () => new Date(NOW_ISO)

const TENANT_A = 'e2e0a000-0000-4000-8000-000000000001'
const SITE_A = 'e2e0a000-0000-4000-8000-000000000002'
const OWNER_A = 'e2e0a000-0000-4000-8000-000000000010'
const MEMBER_A = 'e2e0a000-0000-4000-8000-000000000020'

const TENANT_B = 'e2e0b000-0000-4000-8000-000000000001'
const SITE_B = 'e2e0b000-0000-4000-8000-000000000002'
const OWNER_B = 'e2e0b000-0000-4000-8000-000000000010'
const MEMBER_B = 'e2e0b000-0000-4000-8000-000000000020'

function ownerCtx(tenantId: string, userId: string): TenantContext {
  return {
    tenantId,
    userId,
    membershipId: tenantId === TENANT_A ? MEMBER_A : MEMBER_B,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${tenantId.slice(0, 8)}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

function buildHomePage(headline: string, staffFactId: string): PageData {
  return {
    root: { props: { title: headline, description: `${headline} industrial export storefront.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-e2e-1',
          _v: 1,
          headline,
          subheadline: 'Verified factory-direct export lighting.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-e2e-1',
          _v: 1,
          title: 'Factory Scale',
          items: [{ label: 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-e2e-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

describe(`LAUNCH-REAL-PG-E2E — 真库双主链路端到端验收（${ENGINE}）`, () => {
  let fixture: TestDb
  let adminDb: Db
  let edgeDb: Db
  let workerDb: Db
  let productAId = ''
  let homePageAId = ''
  let homePageBId = ''
  let staffFactAId = ''
  let efficacyFactV1Id = ''

  function actAs(tenantId: string, userId: string): AdminSession {
    const s = { tenantId, userId }
    sessionRef.current = s
    return s
  }

  async function querySiteReleaseTruth(siteId: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const site = (await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [siteId])).rows[0]
      const releases = (
        await tx.query<{ id: string; status: string; storage_prefix: string | null }>(
          'SELECT id, status, storage_prefix FROM site_release WHERE site_id = $1::uuid ORDER BY created_at ASC, id ASC',
          [siteId],
        )
      ).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        releases,
      }
    })
  }

  async function auditInquiries(tenantId: string, idempotencyKey: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{
        id: string
        tenant_id: string
        site_id: string | null
        channel: string
        status: string
        idempotency_key: string
        buyer_name: string | null
        buyer_email: string | null
        buyer_country: string | null
        subject: string | null
        message: string
      }>(
        `SELECT id, tenant_id, site_id, channel, status, idempotency_key,
                buyer_name, buyer_email, buyer_country, subject, message
           FROM inquiry
          WHERE tenant_id = $1::uuid AND idempotency_key = $2`,
        [tenantId, idempotencyKey],
      )
      return res.rows
    })
  }

  async function auditFooterReports(tenantId: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{
        id: string
        tenant_id: string
        source: string
        category: string
        target_url: string
        status: string
      }>(
        `SELECT id, tenant_id, source, category, target_url, status
           FROM abuse_report
          WHERE tenant_id = $1::uuid AND source = 'SITE_FOOTER'
          ORDER BY received_at ASC, id ASC`,
        [tenantId],
      )
      return res.rows
    })
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: true })
    adminDb = createEntryDb(fixture.appDriver, 'admin')
    edgeDb = createEntryDb(fixture.appDriver, 'edge')
    workerDb = createEntryDb(fixture.appDriver, 'worker')
    getDbMock.mockResolvedValue(adminDb)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'e2e-alpha-lighting', 'E2E Alpha Lighting Sdn Bhd', '端到端甲照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'e2e-beta-lighting', 'E2E Beta Lighting Co Ltd', '端到端乙照明', 'VN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner-a@e2e-alpha.example.invalid', 'Alpha Owner'),
           ($2::uuid, 'owner-b@e2e-beta.example.invalid', 'Beta Owner')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($4::uuid, $5::uuid, $6::uuid, 'OWNER', 'ACTIVE')`,
        [MEMBER_A, TENANT_A, OWNER_A, MEMBER_B, TENANT_B, OWNER_B],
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
           ('e2e-alpha-lighting.sites.neutral-host.test', $1::uuid, $2::uuid, NULL, 'SUBDOMAIN_ONLY'),
           ('e2e-beta-lighting.sites.neutral-host.test', $3::uuid, $4::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [TENANT_A, SITE_A, TENANT_B, SITE_B],
      )
      await tx.query(
        `INSERT INTO inquiry_setting (tenant_id, assignment_mode)
         VALUES ($1::uuid, 'ROUND_ROBIN'), ($2::uuid, 'ROUND_ROBIN')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO inquiry_assignment_rule (tenant_id, position, membership_id, enabled)
         VALUES ($1::uuid, 0, $2::uuid, true), ($3::uuid, 0, $4::uuid, true)`,
        [TENANT_A, MEMBER_A, TENANT_B, MEMBER_B],
      )
    })

    const repos = createPgDatabaseRepositories(adminDb)
    const ext = createExtendedPgRepositories(adminDb)

    const staffDraftB = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 90 },
    })
    const staffFactB = (await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: staffDraftB.id })).confirmed
    const createdHomeB = await createHomeDraft(adminDb, { tenantId: TENANT_B, userId: OWNER_B }, SITE_B, 'en', buildHomePage('E2E Beta Lighting V1', staffFactB.id))
    homePageBId = createdHomeB.pageId

    const staffDraftA = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 180 },
    })
    staffFactAId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: staffDraftA.id })).confirmed.id

    const prodA = await ext.upsertProductInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      sku: 'E2E-HB-200',
      modelNo: 'HB-200W',
      nameZh: '工业高棚灯 200W',
      slug: 'e2e-hb-200w',
      status: 'ACTIVE',
    })
    productAId = prodA.id

    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
         VALUES ($1::uuid, $2::uuid, 'en', 'E2E High Bay HB-200W', 'Industrial LED high bay fixture for export warehouses.', ARRAY['IP66'], ARRAY['Warehouses'], 'USER', $3::uuid)`,
        [TENANT_A, prodA.id, OWNER_A],
      )
    })

    const effDraftV1 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: prodA.id,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 175, unit: 'lm/W' },
    })
    efficacyFactV1Id = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftV1.id })).confirmed.id

    const createdHomeA = await createHomeDraft(adminDb, { tenantId: TENANT_A, userId: OWNER_A }, SITE_A, 'en', buildHomePage('E2E Alpha Lighting V1', staffFactAId))
    homePageAId = createdHomeA.pageId
  }, 120_000)

  afterEach(() => {
    configureStorefrontPublishTarget(null)
    sessionRef.current = null
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await fixture?.close()
  }, 60_000)

  it('双主链路端到端：商户建站发布 V1/V2 -> 买家同版读回 -> 表单询盘/举报直连真库 -> 商户收件箱与受控回复草稿闭环', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    const externalFetch = vi.fn(() => {
      throw new Error('Outbound network requests must not be called in isolated E2E test')
    })
    vi.stubGlobal('fetch', externalFetch)

    // 0. 入口最小权限校验：edge 仅 app_public 只写，无 SELECT 权限
    const roleCheck = await edgeDb.asPublic({ tenantId: TENANT_A }, (tx) =>
      tx.query<{
        role: string
        can_insert_inquiry: boolean
        can_select_inquiry: boolean
        can_select_report: boolean
      }>(
        `SELECT current_user::text AS role,
                has_column_privilege(current_user, 'inquiry', 'idempotency_key', 'INSERT') AS can_insert_inquiry,
                has_table_privilege(current_user, 'inquiry', 'SELECT') AS can_select_inquiry,
                has_table_privilege(current_user, 'abuse_report', 'SELECT') AS can_select_report`,
      ),
    )
    expect(roleCheck.rows).toStrictEqual([
      {
        role: 'app_public',
        can_insert_inquiry: true,
        can_select_inquiry: false,
        can_select_report: false,
      },
    ])

    const runtime = createPlatformBackendRuntime({ now: fixedNow })
    expect(runtime.adapters.mail.sandbox).toBe(true)
    expect(runtime.adapters.turnstile.sandbox).toBe(true)

    const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'e2e-alpha-lighting')
    const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'e2e-beta-lighting')

    const publishTarget = {
      siteEngine: runtime.siteEngine,
      edgeKv: runtime.adapters.edgeKv,
      now: fixedNow,
    }
    configureStorefrontPublishTarget(publishTarget)

    const worker = createStorefrontWorker({
      runtime,
      nowMs: () => fixedNow().getTime(),
      pgEdge: {
        edgeDb,
        resolveSiteTarget: async ({ hostname }) => {
          const hostSite = hostname === hostA ? { tenantId: TENANT_A, siteId: SITE_A } : hostname === hostB ? { tenantId: TENANT_B, siteId: SITE_B } : null
          if (!hostSite) return null
          const truth = await querySiteReleaseTruth(hostSite.siteId)
          if (!truth.currentReleaseId) return null
          return {
            tenantId: hostSite.tenantId,
            siteId: hostSite.siteId,
            releaseId: truth.currentReleaseId,
            canonicalSiteUrl: `https://${hostname}/`,
          }
        },
      },
    })

    // 1. 商户 A 与对照商户 B 显式发布 V1 上线
    const sessionA = actAs(TENANT_A, OWNER_A)
    const draftA1 = await loadHomeDraft(adminDb, sessionA, 'en')
    if (draftA1.status !== 'ok' || !draftA1.page) throw new Error('expected saved V1 draft for tenant A')

    const v1A = await runPublishRelease(draftA1.page, 'en', {
      storefrontTarget: publishTarget,
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 1 },
    })
    expect(v1A.ok).toBe(true)
    if (!v1A.ok) throw new Error('expected tenant A V1 publish to succeed')
    expect(v1A.status).toBe('LIVE')
    expect(v1A.storagePrefix).toMatch(new RegExp(`^releases/${TENANT_A}/`))

    const sessionB = actAs(TENANT_B, OWNER_B)
    const draftB1 = await loadHomeDraft(adminDb, sessionB, 'en')
    if (draftB1.status !== 'ok' || !draftB1.page) throw new Error('expected saved V1 draft for tenant B')
    const v1B = await runPublishRelease(draftB1.page, 'en', {
      storefrontTarget: publishTarget,
      target: { siteId: SITE_B, pageId: homePageBId, expectedDraftVersion: 1 },
    })
    expect(v1B.ok).toBe(true)
    if (!v1B.ok) throw new Error('expected tenant B V1 publish to succeed')

    // 校验买家同版读回（首页、商品目录、商品详情、搜索索引）及跨租户隔离
    const getHtml = async (host: string, pathname: string): Promise<string> => {
      const res = await worker.fetch(new Request(`https://${host}${pathname}`))
      expect(res.status, `${host}${pathname}`).toBe(200)
      return res.text()
    }

    const v1HomeA = await getHtml(hostA, '/')
    const v1CatalogA = await getHtml(hostA, '/products')
    const v1DetailA = await getHtml(hostA, '/products/e2e-hb-200w')
    const v1SearchA = await getHtml(hostA, '/search-index.en.json')
    const v1HomeB = await getHtml(hostB, '/')

    expect(v1HomeA).toContain('E2E Alpha Lighting V1')
    expect(v1HomeA).not.toContain('E2E Beta Lighting V1')
    expect(v1CatalogA).toContain('E2E High Bay HB-200W')
    expect(v1DetailA).toContain('175 lm/W')
    expect(v1SearchA).toContain('175 lm/W')
    expect(v1HomeB).toContain('E2E Beta Lighting V1')
    expect(v1HomeB).not.toContain('E2E Alpha Lighting V1')

    // 2. 商户 A 更新已确认光效事实（175 -> 205 lm/W）并发布 V2 -> 验证同版切换与旧版 SUPERSEDED
    const repos = createPgDatabaseRepositories(adminDb)
    const effDraftV2 = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'PRODUCT',
      subjectId: productAId,
      attributeKey: 'luminous_efficacy',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 205, unit: 'lm/W' },
    })
    const confirmEffV2 = await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: effDraftV2.id })
    expect(confirmEffV2.supersededFactId).toBe(efficacyFactV1Id)

    const homePageAV2 = buildHomePage('E2E Alpha Lighting V2', staffFactAId)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE page SET draft_data = $1::jsonb, draft_version = 2 WHERE id = $2::uuid', [
        JSON.stringify({ schemaVersion: 1, locales: { en: homePageAV2 } }),
        homePageAId,
      ])
    })

    actAs(TENANT_A, OWNER_A)
    const v2A = await runPublishRelease(homePageAV2, 'en', {
      storefrontTarget: publishTarget,
      target: { siteId: SITE_A, pageId: homePageAId, expectedDraftVersion: 2 },
    })
    expect(v2A.ok).toBe(true)
    if (!v2A.ok) throw new Error('expected tenant A V2 publish to succeed')
    expect(v2A.version).toBe(2)
    expect(v2A.releaseId).not.toBe(v1A.releaseId)

    const truthA = await querySiteReleaseTruth(SITE_A)
    expect(truthA.currentReleaseId).toBe(v2A.releaseId)
    expect(truthA.releases.find((r) => r.id === v1A.releaseId)?.status).toBe('SUPERSEDED')
    expect(truthA.releases.find((r) => r.id === v2A.releaseId)?.status).toBe('LIVE')

    const v2HomeA = await getHtml(hostA, '/')
    const v2DetailA = await getHtml(hostA, '/products/e2e-hb-200w')
    const v2SearchA = await getHtml(hostA, '/search-index.en.json')
    expect(v2HomeA).toContain('E2E Alpha Lighting V2')
    expect(v2DetailA).toContain('205 lm/W')
    expect(v2DetailA).not.toContain('175 lm/W')
    expect(v2SearchA).toContain('205 lm/W')

    // 3. 主链路 ③：买家在 V2 同版站点提交表单询盘（并发幂等 + 伪造租户载荷）-> edgeDb 直连真库（零写内存 Store）
    const submitMemorySpy = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
    const sharedIdemKey = 'launch-real-pg-e2e-idem-0001'
    const makeInquiryReq = (host: string, fields: Record<string, string>, country: string) =>
      new Request(`https://${host}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'cf-connecting-ip': '198.51.100.77',
          'cf-ipcountry': country,
        },
        body: new URLSearchParams(fields).toString(),
      })

    const buyerPayloadA = {
      tenantId: TENANT_B,
      idempotencyKey: sharedIdemKey,
      name: 'Hannah Lindqvist',
      email: 'hannah@nordic-lighting.example.invalid',
      company: 'Nordic Lighting AB',
      phone: '+46-8-5550199',
      subject: 'RFQ 300x HB-200W',
      quantity: '300',
      message: 'Please quote FOB Ningbo for 300 units of HB-200W with 205 lm/W datasheet.',
      consent: 'on',
      landingPath: '/products/e2e-hb-200w',
      utmSource: 'organic',
      'cf-turnstile-response': 'test-turnstile-pass',
    }

    const [inqRes1, inqRes2] = await Promise.all([
      worker.fetch(makeInquiryReq(hostA, buyerPayloadA, 'SE')),
      worker.fetch(makeInquiryReq(hostA, buyerPayloadA, 'SE')),
    ])
    const inqRes3 = await worker.fetch(makeInquiryReq(hostA, { ...buyerPayloadA, message: 'Tampered replay must not overwrite row.' }, 'SE'))

    for (const res of [inqRes1, inqRes2, inqRes3]) {
      expect(res.status).toBe(202)
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(await res.json()).toStrictEqual({ accepted: true })
    }

    expect(submitMemorySpy).not.toHaveBeenCalled()
    expect(runtime.crmInquiries.listMerchantInquiries(ownerCtx(TENANT_A, OWNER_A), { includeSpam: true })).toHaveLength(0)

    const rowsA = await auditInquiries(TENANT_A, sharedIdemKey)
    expect(rowsA).toHaveLength(1)
    expect(rowsA[0]).toMatchObject({
      tenant_id: TENANT_A,
      site_id: SITE_A,
      channel: 'WEB_FORM',
      status: 'NEW',
      idempotency_key: sharedIdemKey,
      buyer_name: 'Hannah Lindqvist',
      buyer_email: 'hannah@nordic-lighting.example.invalid',
      buyer_country: 'SE',
      message: buyerPayloadA.message,
    })

    // 对照租户 B 提交同幂等键询盘：跨租户独立落库
    const inqResB = await worker.fetch(
      makeInquiryReq(
        hostB,
        {
          tenantId: TENANT_A,
          idempotencyKey: sharedIdemKey,
          name: 'Lukas Meyer',
          email: 'lukas@meyer-electro.example.invalid',
          message: 'Requesting catalog lead time for Tenant B.',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
        'DE',
      ),
    )
    expect(inqResB.status).toBe(202)
    const rowsB = await auditInquiries(TENANT_B, sharedIdemKey)
    expect(rowsB).toHaveLength(1)
    expect(rowsB[0]?.tenant_id).toBe(TENANT_B)
    expect(rowsB[0]?.site_id).toBe(SITE_B)

    // 4. 商户收件箱真库读回 + 跨租户 RLS 隔离 + 自动分单 + 受控回复草稿（未审批不自动外发）
    const inquiryAId = rowsA[0]?.id
    const inquiryBId = rowsB[0]?.id
    if (!inquiryAId || !inquiryBId) throw new Error('expected persisted inquiry IDs for both tenants')

    const inboxA = await listMemberInquiryInboxInDb(adminDb, TENANT_A, OWNER_A)
    const inboxB = await listMemberInquiryInboxInDb(adminDb, TENANT_B, OWNER_B)
    expect(inboxA.map((item) => item.id)).toContain(inquiryAId)
    expect(inboxA.map((item) => item.id)).not.toContain(inquiryBId)
    expect(inboxB.map((item) => item.id)).toContain(inquiryBId)
    expect(inboxB.map((item) => item.id)).not.toContain(inquiryAId)

    const assignedOwnerA = await autoAssignInquiryInDb(workerDb, TENANT_A, inquiryAId)
    expect(assignedOwnerA).toBe(OWNER_A)

    const draftInput = {
      inquiryId: inquiryAId,
      language: 'en',
      subject: 'Re: RFQ 300x HB-200W',
      body: 'Thank you for your inquiry. Attached is our preliminary 205 lm/W specification sheet pending formal quotation approval.',
      idempotencyKey: 'e2e-reply-draft-key-0001',
    }
    const draft1 = await saveOwnManualDraftInDb(adminDb, TENANT_A, OWNER_A, draftInput)
    const draft2 = await saveOwnManualDraftInDb(adminDb, TENANT_A, OWNER_A, draftInput)
    expect(draft1.status).toBe('DRAFT')
    expect(draft2).toStrictEqual(draft1)
    expect(await getLatestOwnReplyDeliveryInDb(adminDb, TENANT_A, OWNER_A, inquiryAId)).toBeNull()

    // 跨租户回复拒绝
    await expect(
      saveOwnManualDraftInDb(adminDb, TENANT_B, OWNER_B, {
        ...draftInput,
        idempotencyKey: 'e2e-reply-draft-cross-0002',
      }),
    ).rejects.toThrow()

    // 5. 页脚举报 /_api/report 同版直连真库（防伪造归属、幂等、跨租户隔离）
    const reportSubmissionId = 'e2e00000-4444-4000-8000-000000000088'
    const makeReportReq = () =>
      new Request(`https://${hostA}/_api/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: TENANT_B,
          targetUrl: 'https://spoofed.example.invalid/',
          category: 'COUNTERFEIT',
          submissionId: reportSubmissionId,
        }),
      })

    const rep1 = await worker.fetch(makeReportReq())
    const rep2 = await worker.fetch(makeReportReq())
    expect(rep1.status).toBe(202)
    expect(rep2.status).toBe(202)
    expect(await rep1.json()).toStrictEqual({ accepted: true })
    expect(await rep2.json()).toStrictEqual({ accepted: true })

    const reportsA = await auditFooterReports(TENANT_A)
    expect(reportsA).toHaveLength(1)
    expect(reportsA[0]).toMatchObject({
      tenant_id: TENANT_A,
      source: 'SITE_FOOTER',
      category: 'COUNTERFEIT',
      target_url: `https://${hostA}/`,
      status: 'NEW',
    })

    expect(externalFetch).not.toHaveBeenCalled()
    expect(runtime.adapters.mail.listInboxForTenant(TENANT_A)).toHaveLength(0)
  }, 120_000)
})
