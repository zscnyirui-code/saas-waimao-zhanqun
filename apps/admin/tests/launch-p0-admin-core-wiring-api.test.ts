// LAUNCH-P0-ADMIN-CORE-WIRING（P0 上线核心主链路 API + 全量迁移 PostgreSQL / PGlite 验收测试）：
// 覆盖 5 大商户后台操作切片在 DB_ENTRY=admin（仅 app_user/app_auth，无 app_platform）下的真实入库、跨会话读回、
// 状态机推进、质检阻断与回滚、双语回复待填项防承诺门禁、诚实沙盒/测试模式标识与跨租户 RLS 隔离：
//   1) 开通向导（/api/onboarding/session + /api/onboarding/industry + /api/onboarding/markets）
//   2) 商品管理与事实账本（/api/merchant/products* + /api/merchant/facts*，含 UTC 日界到期状态与高风险证据门禁）
//   3) 站点发布台（/api/releases + /api/releases/[id]/qa-report + /api/releases/[id]/rollback）
//   4) 询盘收件箱与双语受控回复（/api/merchant/inquiries*，含 VIEWER PII 脱敏、待填商业承诺阻断与诚实沙盒代发回执）
//   5) 报价与收款请求（/api/merchant/quotes* + /api/payment-requests*，含同一事务 quote_version 与 TEST 沙盒/线下核销标识）
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as confirmMerchantFactRoute } from '../src/app/api/merchant/facts/[factId]/confirm/route'
import { POST as createMerchantFactRoute, GET as listMerchantFactsRoute } from '../src/app/api/merchant/facts/route'
import { POST as assignMerchantInquiryRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { PUT as saveMerchantInquiryReplyDraftRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as sendMerchantInquiryReplyRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as getMerchantInquiryDetailRoute } from '../src/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listMerchantInquiriesRoute } from '../src/app/api/merchant/inquiries/route'
import { PATCH as patchMerchantProductBasicRoute } from '../src/app/api/merchant/products/[productId]/basic/route'
import { PUT as putMerchantProductCopyRoute } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { POST as createMerchantProductRoute, GET as listMerchantProductsRoute } from '../src/app/api/merchant/products/route'
import { GET as getMerchantQuoteDetailRoute, PATCH as updateMerchantQuoteRoute } from '../src/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendMerchantQuoteRoute } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createMerchantQuoteRoute, GET as listMerchantQuotesRoute } from '../src/app/api/merchant/quotes/route'
import { POST as confirmOnboardingIndustryRoute } from '../src/app/api/onboarding/industry/route'
import { GET as getOnboardingMarketsRoute, POST as saveOnboardingMarketsRoute } from '../src/app/api/onboarding/markets/route'
import { POST as openOnboardingSessionRoute } from '../src/app/api/onboarding/session/route'
import { GET as getPaymentRequestStatusRoute } from '../src/app/api/payment-requests/[requestId]/status/route'
import { POST as createPaymentRequestRoute, GET as listPaymentRequestsRoute } from '../src/app/api/payment-requests/route'
import { GET as getReleaseQaReportRoute } from '../src/app/api/releases/[releaseId]/qa-report/route'
import { POST as rollbackReleaseRoute } from '../src/app/api/releases/[releaseId]/rollback/route'
import { GET as listReleasesRoute, POST as publishReleaseRoute } from '../src/app/api/releases/route'
import { createHomeDraft, saveDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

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

const ORIGIN = 'https://admin.example.test'

const TENANT_A = '1a000000-0000-4000-8000-000000000001'
const OWNER_A = '1a000000-0000-4000-8000-000000000011'
const SALES_A = '1a000000-0000-4000-8000-000000000012'
const VIEWER_A = '1a000000-0000-4000-8000-000000000013'
const PSP_CONN_A = '1a000000-0000-4000-8000-000000000021'

const TENANT_B = '1b000000-0000-4000-8000-000000000001'
const OWNER_B = '1b000000-0000-4000-8000-000000000011'

const PACK_CODE = 'launch_lighting_pack'

function jsonRequest(pathname: string, method: 'POST' | 'PUT' | 'PATCH', body?: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function getRequest(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

function buildHomePageWithFact(title: string, factId: string): PageData {
  return {
    root: { props: { title, description: `${title} official manufacturing storefront.` } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'home-hero-1',
          _v: 1,
          headline: title,
          subheadline: 'Industrial export lighting systems.',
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
          items: [{ label: 'Staff Count', value: { $fact: factId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'home-inquiry-1',
          _v: 1,
          title: 'Request a Quote',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We use your contact details solely to reply to this inquiry.',
          successMessage: 'Thank you. Your inquiry was submitted.',
        },
      },
    ],
  }
}

describe('LAUNCH-P0-ADMIN-CORE-WIRING 商户后台五大核心操作切片真实 PostgreSQL API 与跨租户隔离验收', () => {
  let fixture: TestDb
  let db: Db
  let inquiryAId = ''
  let expiredFactAId = ''

  function asMember(tenantId: string, userId: string): AdminSession {
    const next = { tenantId, userId }
    sessionRef.current = next
    return next
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    inquiryAId = randomUUID()
    expiredFactAId = randomUUID()

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')

      await tx.query(
        `INSERT INTO industry_pack (code, names, enabled)
         VALUES ($1, '{"en":"Commercial Lighting","zh-CN":"商业照明"}'::jsonb, true)`,
        [PACK_CODE],
      )
      await tx.query(`INSERT INTO pack_version (pack_id, version) SELECT id, '1.0' FROM industry_pack WHERE code = $1`, [PACK_CODE])
      await tx.query(
        `INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
         SELECT id, 'founded_year', 'COMMON', ARRAY['COMPANY'], 'number', 'HIGH', '{"zh-CN":"成立年份","en":"Founded Year"}'::jsonb
         FROM pack_version WHERE pack_code = $1`,
        [PACK_CODE],
      )
      await tx.query(
        `UPDATE pack_version SET status = 'PUBLISHED', changelog = '{"en":"Initial"}'::jsonb, published_at = now() - interval '1 day'
         WHERE pack_code = $1`,
        [PACK_CODE],
      )

      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'alpha-lighting', 'Alpha Lighting Co., Ltd.', '阿尔法照明', 'CN', NULL, NULL, 'ONBOARDING'),
           ($2::uuid, 'beta-machinery', 'Beta Machinery GmbH', '贝塔机械', 'DE', $3, '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B, PACK_CODE],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner@alpha-lighting.test', 'Alpha Owner'),
           ($2::uuid, 'sales@alpha-lighting.test', 'Alpha Sales'),
           ($3::uuid, 'viewer@alpha-lighting.test', 'Alpha Viewer'),
           ($4::uuid, 'owner@beta-machinery.test', 'Beta Owner')`,
        [OWNER_A, SALES_A, VIEWER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($4::uuid, $2::uuid, $5::uuid, 'SALES', 'ACTIVE'),
           ($6::uuid, $2::uuid, $7::uuid, 'VIEWER', 'ACTIVE'),
           ($8::uuid, $9::uuid, $10::uuid, 'OWNER', 'ACTIVE')`,
        [randomUUID(), TENANT_A, OWNER_A, randomUUID(), SALES_A, randomUUID(), VIEWER_A, randomUUID(), TENANT_B, OWNER_B],
      )

      // 预置白名单付款链接域名，并为 Tenant A 配置一条 TEST 沙盒支付机构连接（PayPal via Hyperswitch）与 PAYMENTS=ACTIVE 能力
      await tx.query(
        `INSERT INTO payment_link_domain (host, provider_label, enabled)
         VALUES ('buy.stripe.com', 'Stripe', true)
         ON CONFLICT (host) DO NOTHING`,
      )
    })

    // 以 Tenant A OWNER 成员身份创建 TEST 沙盒 PSP 连接与一条已确认后有效期提前至 UTC 今日的到期事实
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO psp_connection (id, tenant_id, provider, adapter, mode, status, connector_ref, credential_last4, connected_by)
         VALUES ($1::uuid, $2::uuid, 'PAYPAL', 'HYPERSWITCH', 'TEST', 'ACTIVE', 'hs_conn_alpha_sandbox', '9876', $3::uuid)`,
        [PSP_CONN_A, TENANT_A, OWNER_A],
      )
      await tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, risk_level, status, confirmed_by, confirmed_at, valid_until)
         VALUES (
           $1::uuid, $2::uuid, 'COMPANY', NULL, 'legacy_price_validity_note',
           '{"t":"text","text":"Q3 Promotional Tariff"}'::jsonb,
           'OWNER_INPUT', 'LOW', 'CONFIRMED', $3::uuid, now() - interval '30 days',
           (now() AT TIME ZONE 'UTC')::date + 7
         )`,
        [expiredFactAId, TENANT_A, OWNER_A],
      )
      await tx.query(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date WHERE id = $1::uuid`, [expiredFactAId])
    })

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
         VALUES
           ($1::uuid, $2::uuid, 'PAYMENTS', 'ACTIVE'),
           ($1::uuid, $2::uuid, 'METHOD:PAYPAL', 'ACTIVE')`,
        [TENANT_A, PSP_CONN_A],
      )

      // 预置一条买家通过公开询盘入口提交的真实询盘（与买家端 Worker 入库表结构一致）
      await tx.query(
        `INSERT INTO inquiry (
           id, tenant_id, channel, status, buyer_name, buyer_company, buyer_email, buyer_phone, buyer_country,
           language, subject, message, idempotency_key, consent
         ) VALUES (
           $1::uuid, $2::uuid, 'WEB_FORM', 'NEW',
           'Elena Fischer', 'Nordlicht Projektbau GmbH', 'elena.fischer@nordlicht.example', '+49-40-5550199', 'DE',
           'en', 'Cold-storage IP65 linear luminaires inquiry',
           'We need 1,200 IP65 linear tri-proof luminaires for Hamburg cold-storage retrofit. Please advise MOQ and lead time.',
           'inq-intake-alpha-0001', '{"version":"1.0","acceptedAt":"2026-12-14T05:00:00.000Z"}'::jsonb
         )`,
        [inquiryAId, TENANT_A],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fixture?.close()
  })

  it('Slice 1（开通向导）：确认行业后保存目标市场与站点语言，更新 site 语言并支持新会话完整读回且跨租户隔离', async () => {
    asMember(TENANT_A, OWNER_A)

    const openRes = await openOnboardingSessionRoute(new Request(`${ORIGIN}/api/onboarding/session`, { method: 'POST', headers: { Origin: ORIGIN } }))
    expect(openRes.status).toBe(200)
    const opened = (await openRes.json()) as { session: { id: string; currentStep: string; completedSteps: string[] } }
    expect(opened.session.currentStep).toBe('INDUSTRY')

    const indRes = await confirmOnboardingIndustryRoute(
      jsonRequest('/api/onboarding/industry', 'POST', {
        sessionId: opened.session.id,
        industryCode: PACK_CODE,
        businessType: 'oem',
      }),
    )
    expect(indRes.status).toBe(200)
    expect(await indRes.json()).toEqual({ changed: true })

    // 拒绝伪造 tenantId 字段或非法市场代码
    const badRes = await saveOnboardingMarketsRoute(
      jsonRequest('/api/onboarding/markets', 'POST', {
        sessionId: opened.session.id,
        targetMarkets: ['eu'],
        siteLocales: ['en'],
        defaultLocale: 'en',
      }),
    )
    expect(badRes.status).toBe(400)

    const saveRes = await saveOnboardingMarketsRoute(
      jsonRequest('/api/onboarding/markets', 'POST', {
        sessionId: opened.session.id,
        targetMarkets: ['DE', 'US'],
        siteLocales: ['en', 'zh-CN'],
        defaultLocale: 'en',
      }),
    )
    expect(saveRes.status).toBe(200)
    const saved = (await saveRes.json()) as {
      changed: boolean
      session: {
        id: string
        currentStep: string
        completedSteps: string[]
        targetMarkets: string[]
        siteLocales: string[]
        defaultLocale: string
      }
    }
    expect(saved.changed).toBe(true)
    expect(saved.session).toMatchObject({
      id: opened.session.id,
      currentStep: 'MATERIALS',
      targetMarkets: ['DE', 'US'],
      siteLocales: ['en', 'zh-CN'],
      defaultLocale: 'en',
    })
    expect(saved.session.completedSteps).toEqual(expect.arrayContaining(['INDUSTRY', 'MARKETS']))

    // 模拟重开浏览器新会话：GET /api/onboarding/markets 与 POST /api/onboarding/session 均读回已持久化状态
    asMember(TENANT_A, OWNER_A)
    const readbackRes = await getOnboardingMarketsRoute(getRequest('/api/onboarding/markets'))
    expect(readbackRes.status).toBe(200)
    const readback = (await readbackRes.json()) as {
      session: {
        id: string
        industryCode: string
        businessType: string
        currentStep: string
        completedSteps: string[]
        targetMarkets: string[]
        siteLocales: string[]
        defaultLocale: string
      }
    }
    expect(readback.session).toMatchObject({
      id: opened.session.id,
      industryCode: PACK_CODE,
      businessType: 'oem',
      currentStep: 'MATERIALS',
      targetMarkets: ['DE', 'US'],
      siteLocales: ['en', 'zh-CN'],
      defaultLocale: 'en',
    })

    // 跨租户隔离：Tenant B 读不到 Tenant A 的开通进度，也不能写 Tenant A 的 sessionId
    asMember(TENANT_B, OWNER_B)
    const tenantBRead = await getOnboardingMarketsRoute(getRequest('/api/onboarding/markets'))
    expect(tenantBRead.status).toBe(200)
    expect((await tenantBRead.json()) as { session: unknown }).toEqual({ session: null })

    const tenantBWrite = await saveOnboardingMarketsRoute(
      jsonRequest('/api/onboarding/markets', 'POST', {
        sessionId: opened.session.id,
        targetMarkets: ['DE'],
        siteLocales: ['en'],
        defaultLocale: 'en',
      }),
    )
    expect(tenantBWrite.status).toBe(404)
  })

  it('Slice 2（商品与事实账本）：商品新建/多语种文案/上架状态持久化，事实草稿新建/人工确认/UTC 到期显示与高风险拦截', async () => {
    asMember(TENANT_A, OWNER_A)

    const createProdRes = await createMerchantProductRoute(
      jsonRequest('/api/merchant/products', 'POST', {
        nameZh: 'IP65 三防线性灯 1200mm',
        slug: 'ip65-tri-proof-1200',
        sku: 'AL-TP-1200',
        modelNo: 'TP1200-40W',
        priceDisplay: 'INQUIRY',
      }),
    )
    expect(createProdRes.status).toBe(201)
    const createdProd = (await createProdRes.json()) as { product: { id: string; status: string; slug: string } }
    expect(createdProd.product.status).toBe('DRAFT')
    const productId = createdProd.product.id

    // 在 DRAFT 状态下经既有锁定文案接口写入英文文案
    const copyRes = await putMerchantProductCopyRoute(
      jsonRequest(`/api/merchant/products/${productId}/copy/en`, 'PUT', {
        expected: null,
        next: {
          locale: 'en',
          title: 'IP65 Linear Tri-Proof Luminaire 1200mm',
          description: '40W cold-storage industrial linear luminaire with tool-free terminal block.',
          sellingPoints: ['IP65 waterproof', '150 lm/W efficacy'],
          applications: ['Cold storage', 'Logistics warehouse'],
        },
      }),
      { params: Promise.resolve({ productId, locale: 'en' }) },
    )
    expect(copyRes.status).toBe(200)

    // 更新产品基础资料并切换为 ACTIVE 上架状态
    const patchProdRes = await patchMerchantProductBasicRoute(
      jsonRequest(`/api/merchant/products/${productId}/basic`, 'PATCH', {
        nameZh: 'IP65 三防线性灯 1200mm（冷库版）',
        modelNo: 'TP1200-40W-CS',
        status: 'ACTIVE',
      }),
      { params: Promise.resolve({ productId }) },
    )
    expect(patchProdRes.status).toBe(200)
    const patchedProd = (await patchProdRes.json()) as { product: { id: string; status: string; modelNo: string; localesWithCopy: string[] } }
    expect(patchedProd.product.status).toBe('ACTIVE')
    expect(patchedProd.product.modelNo).toBe('TP1200-40W-CS')
    expect(patchedProd.product.localesWithCopy).toContain('en')

    // 新建产品参数候选事实并人工确认
    const createProdFactRes = await createMerchantFactRoute(
      jsonRequest('/api/merchant/facts', 'POST', {
        subjectType: 'PRODUCT',
        subjectId: productId,
        attributeKey: 'luminous_efficacy_lm_w',
        value: { t: 'number', n: 150, unit: 'lm/W' },
      }),
    )
    expect(createProdFactRes.status).toBe(201)
    const createdProdFact = (await createProdFactRes.json()) as { fact: { id: string; status: string; effectiveStatus: string } }
    expect(createdProdFact.fact.status).toBe('DRAFT')
    expect(createdProdFact.fact.effectiveStatus).toBe('pending')

    const confirmProdFactRes = await confirmMerchantFactRoute(jsonRequest(`/api/merchant/facts/${createdProdFact.fact.id}/confirm`, 'POST', {}), {
      params: Promise.resolve({ factId: createdProdFact.fact.id }),
    })
    expect(confirmProdFactRes.status).toBe(200)
    const confirmedProdFact = (await confirmProdFactRes.json()) as { fact: { id: string; status: string; effectiveStatus: string } }
    expect(confirmedProdFact.fact.status).toBe('CONFIRMED')
    expect(confirmedProdFact.fact.effectiveStatus).toBe('confirmed')

    // 高风险事实（如 founded_year / certification_claim）无平台核验通过证据时拒绝直接确认并返回 409
    const highRiskRes = await createMerchantFactRoute(
      jsonRequest('/api/merchant/facts', 'POST', {
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'founded_year',
        value: { t: 'number', n: 2012 },
      }),
    )
    expect(highRiskRes.status).toBe(201)
    const highRiskFact = (await highRiskRes.json()) as { fact: { id: string; riskLevel: string } }
    expect(highRiskFact.fact.riskLevel).toBe('HIGH')

    const confirmHighRiskRes = await confirmMerchantFactRoute(jsonRequest(`/api/merchant/facts/${highRiskFact.fact.id}/confirm`, 'POST', {}), {
      params: Promise.resolve({ factId: highRiskFact.fact.id }),
    })
    expect(confirmHighRiskRes.status).toBe(409)

    // 读回商品列表与事实账本：核对商品已确认事实计数，且 valid_until <= UTC 今日的事实显示为 expired
    const listProdRes = await listMerchantProductsRoute(getRequest('/api/merchant/products'))
    expect(listProdRes.status).toBe(200)
    const prodSnapshot = (await listProdRes.json()) as {
      products: Array<{ id: string; status: string; confirmedFactCount: number; localesWithCopy: string[] }>
    }
    const foundProd = prodSnapshot.products.find((p) => p.id === productId)
    expect(foundProd).toMatchObject({
      id: productId,
      status: 'ACTIVE',
      confirmedFactCount: 1,
    })

    const listFactsRes = await listMerchantFactsRoute(getRequest('/api/merchant/facts'))
    expect(listFactsRes.status).toBe(200)
    const factsSnapshot = (await listFactsRes.json()) as {
      utcToday: string
      counts: { pending: number; confirmed: number; expired: number; rejected: number }
      items: Array<{ id: string; status: string; effectiveStatus: string; effectiveExpired: boolean }>
    }
    expect(factsSnapshot.utcToday).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const expiredItem = factsSnapshot.items.find((f) => f.id === expiredFactAId)
    expect(expiredItem).toMatchObject({
      id: expiredFactAId,
      effectiveStatus: 'expired',
      effectiveExpired: true,
    })
    expect(factsSnapshot.counts.expired).toBeGreaterThanOrEqual(1)

    // 跨租户隔离：Tenant B 看不到 Tenant A 的任何商品与事实
    asMember(TENANT_B, OWNER_B)
    const tenantBProds = (await (await listMerchantProductsRoute(getRequest('/api/merchant/products'))).json()) as { products: unknown[] }
    expect(tenantBProds.products).toEqual([])
    const tenantBFacts = (await (await listMerchantFactsRoute(getRequest('/api/merchant/facts'))).json()) as { items: unknown[] }
    expect(tenantBFacts.items).toEqual([])
  })

  it('Slice 3（站点发布台）：引用未确认事实时质检阻断并保留报告，确认事实后发布 v1/v2 LIVE 并可显式回滚至 v1', async () => {
    const sessionA = asMember(TENANT_A, OWNER_A)

    // 新建一条 DRAFT 公司规模事实并绑定到首页草稿
    const draftStaffFactRes = await createMerchantFactRoute(
      jsonRequest('/api/merchant/facts', 'POST', {
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'employee_headcount_band',
        value: { t: 'text', text: '180+ Engineers & Technicians' },
      }),
    )
    expect(draftStaffFactRes.status).toBe(201)
    const staffFactId = ((await draftStaffFactRes.json()) as { fact: { id: string } }).fact.id

    const siteId = await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO site (tenant_id, default_locale, locales)
         VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'])
         ON CONFLICT (tenant_id) DO NOTHING`,
        [TENANT_A],
      )
      const r = await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid', [TENANT_A])
      return r.rows[0]?.id ?? ''
    })
    expect(siteId).toMatch(/^[0-9a-f-]{36}$/i)

    const homePageV1 = buildHomePageWithFact('Alpha Lighting Export Hub V1', staffFactId)
    const createdHome = await createHomeDraft(db, sessionA, siteId, 'en', homePageV1)

    // 1. 事实仍为 DRAFT 时触发显式发布：必须被数据库质检阻断（422），保留 FAILED 版本与阻断报告，且 currentReleaseId 仍为空
    const blockedRes = await publishReleaseRoute(jsonRequest('/api/releases', 'POST', { locale: 'en' }))
    expect(blockedRes.status).toBe(422)
    const blockedBody = (await blockedRes.json()) as {
      ok: false
      code: string
      releaseId: string
      qaReportId: string
      findings: Array<{ severity: string; code: string }>
    }
    expect(blockedBody.ok).toBe(false)
    expect(blockedBody.code).toBe('validation_failed')
    expect(blockedBody.findings.some((f) => f.severity === 'BLOCKER' && f.code === 'unconfirmed_fact')).toBe(true)

    const qaRes = await getReleaseQaReportRoute(getRequest(`/api/releases/${blockedBody.releaseId}/qa-report`), {
      params: Promise.resolve({ releaseId: blockedBody.releaseId }),
    })
    expect(qaRes.status).toBe(200)
    const qaBody = (await qaRes.json()) as {
      releaseId: string
      report: { status: string; blockingCount: number; findings: Array<{ code: string }> } | null
    }
    expect(qaBody.report?.status).toBe('FAILED')
    expect(qaBody.report?.blockingCount).toBeGreaterThanOrEqual(1)

    // 2. 人工确认该事实后再次发布：推进为 LIVE，返回真实版本号与回执
    const confirmStaffRes = await confirmMerchantFactRoute(jsonRequest(`/api/merchant/facts/${staffFactId}/confirm`, 'POST', {}), {
      params: Promise.resolve({ factId: staffFactId }),
    })
    expect(confirmStaffRes.status).toBe(200)

    const liveV1Res = await publishReleaseRoute(jsonRequest('/api/releases', 'POST', { locale: 'en' }))
    expect(liveV1Res.status).toBe(200)
    const liveV1 = (await liveV1Res.json()) as {
      ok: true
      release: { id: string; version: number; status: string; qaStatus: string }
    }
    expect(liveV1.ok).toBe(true)
    expect(liveV1.release.status).toBe('LIVE')
    expect(liveV1.release.qaStatus).toBe('PASSED')

    // 3. 修改首页草稿并发布第二版 LIVE，原版本变为 SUPERSEDED
    const savedV2 = await saveDraft(db, sessionA, {
      pageId: createdHome.pageId,
      locale: 'en',
      baseVersion: createdHome.draftVersion,
      data: buildHomePageWithFact('Alpha Lighting Export Hub V2', staffFactId),
      requiredBlockIds: [],
    })
    expect(savedV2).toMatchObject({ ok: true })
    const liveV2Res = await publishReleaseRoute(jsonRequest('/api/releases', 'POST', { locale: 'en' }))
    expect(liveV2Res.status).toBe(200)
    const liveV2 = (await liveV2Res.json()) as {
      ok: true
      release: { id: string; version: number; status: string }
    }
    expect(liveV2.release.status).toBe('LIVE')
    expect(liveV2.release.version).toBeGreaterThan(liveV1.release.version)

    // 4. 显式回滚到第一版：新建引用第一版规格的候选并通过质检切回 LIVE，记录 rollbackOfId
    const rollbackRes = await rollbackReleaseRoute(jsonRequest(`/api/releases/${liveV1.release.id}/rollback`, 'POST', {}), {
      params: Promise.resolve({ releaseId: liveV1.release.id }),
    })
    expect(rollbackRes.status).toBe(200)
    const rolledBack = (await rollbackRes.json()) as {
      ok: true
      release: { id: string; version: number; status: string; rollbackOfId: string; rollbackOfVersion: number }
    }
    expect(rolledBack.ok).toBe(true)
    expect(rolledBack.release.status).toBe('LIVE')
    expect(rolledBack.release.rollbackOfId).toBe(liveV1.release.id)
    expect(rolledBack.release.rollbackOfVersion).toBe(liveV1.release.version)

    const historyRes = await listReleasesRoute(getRequest('/api/releases'))
    expect(historyRes.status).toBe(200)
    const history = (await historyRes.json()) as {
      site: { currentReleaseId: string | null }
      releases: Array<{ id: string; status: string; rollbackOfId: string | null }>
    }
    expect(history.site.currentReleaseId).toBe(rolledBack.release.id)
    expect(history.releases.find((r) => r.id === liveV2.release.id)?.status).toBe('SUPERSEDED')

    // 跨租户隔离：Tenant B 无法读取或回滚 Tenant A 的发布记录
    asMember(TENANT_B, OWNER_B)
    const tenantBRollback = await rollbackReleaseRoute(jsonRequest(`/api/releases/${liveV1.release.id}/rollback`, 'POST', {}), {
      params: Promise.resolve({ releaseId: liveV1.release.id }),
    })
    expect(tenantBRollback.status).toBe(404)
  })

  it('Slice 4（询盘收件箱与双语受控回复）：读取买家原文、VIEWER 脱敏、认领接单、待填商业承诺阻断与诚实沙盒代发回执', async () => {
    // 1. VIEWER 可读询盘原文但买家邮箱与电话必须脱敏
    asMember(TENANT_A, VIEWER_A)
    const viewerListRes = await listMerchantInquiriesRoute(getRequest('/api/merchant/inquiries'))
    expect(viewerListRes.status).toBe(200)
    const viewerList = (await viewerListRes.json()) as {
      items: Array<{ id: string; buyerEmail: string | null; buyerPhone: string | null; piiRedacted: boolean }>
    }
    const viewerRow = viewerList.items.find((i) => i.id === inquiryAId)
    expect(viewerRow).toBeDefined()
    expect(viewerRow?.piiRedacted).toBe(true)
    expect(viewerRow?.buyerEmail).toBeNull()
    expect(viewerRow?.buyerPhone).toBeNull()

    // 2. OWNER 读取完整询盘并指派给 SALES_A，SALES_A 读取买家完整原文
    asMember(TENANT_A, OWNER_A)
    const assignRes = await assignMerchantInquiryRoute(jsonRequest(`/api/merchant/inquiries/${inquiryAId}/assign`, 'POST', { assigneeId: SALES_A }), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(assignRes.status).toBe(200)
    const assigned = (await assignRes.json()) as { inquiry: { id: string; assigneeId: string; status: string } }
    expect(assigned.inquiry.assigneeId).toBe(SALES_A)
    expect(assigned.inquiry.status).toBe('IN_PROGRESS')

    asMember(TENANT_A, SALES_A)
    const detailRes = await getMerchantInquiryDetailRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as {
      inquiry: { id: string; buyerEmail: string | null; message: string }
    }
    expect(detail.inquiry.buyerEmail).toBe('elena.fischer@nordlicht.example')
    expect(detail.inquiry.message).toContain('1,200 IP65 linear tri-proof luminaires')

    // 3. 保存含未决价格待填项（pendingFields）的双语回复草稿 -> 点批准发送必须被 409 拦截（不替商户承诺价格/交期）
    const draftWithPendingRes = await saveMerchantInquiryReplyDraftRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-draft`, 'PUT', {
        language: 'en',
        tone: 'DETAILED',
        subject: 'Re: IP65 Linear Tri-Proof Luminaires for Hamburg Retrofit',
        body: 'Dear Elena, thank you for your inquiry regarding 1,200 pcs TP1200-40W-CS. MOQ is 200 pcs. Unit FOB price: [TBD].',
        translation: '尊敬的 Elena，感谢询价 1,200 支 TP1200-40W-CS。起订量 200 支，FOB 单价：[待确认]。',
        translationLocale: 'zh-CN',
        pendingFields: [{ key: 'fob_price', kind: 'PRICE', label: 'FOB Unit Price' }],
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(draftWithPendingRes.status).toBe(200)
    const draftWithPending = (await draftWithPendingRes.json()) as { draft: { id: string; pendingFields: unknown[] } }
    expect(draftWithPending.draft.pendingFields).toHaveLength(1)

    const blockedSendRes = await sendMerchantInquiryReplyRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-send`, 'POST', {
        draftId: draftWithPending.draft.id,
        idempotencyKey: 'reply-send-blocked-0001',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(blockedSendRes.status).toBe(409)

    // 4. 人工填清商业条款并清空 pendingFields -> 批准并排入平台代发队列，如实返回 QUEUED 与 SANDBOX_QUEUE（绝不伪造外部已送达）
    const resolvedDraftRes = await saveMerchantInquiryReplyDraftRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-draft`, 'PUT', {
        language: 'en',
        tone: 'DETAILED',
        subject: 'Re: IP65 Linear Tri-Proof Luminaires for Hamburg Retrofit',
        body: 'Dear Elena, thank you for your inquiry. For 1,200 pcs TP1200-40W-CS, our FOB Shenzhen unit price is USD 18.50 with 21 days lead time.',
        translation: '尊敬的 Elena，感谢询价。1,200 支 TP1200-40W-CS 的深圳 FOB 单价为 18.50 美元，交期 21 天。',
        translationLocale: 'zh-CN',
        pendingFields: [],
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(resolvedDraftRes.status).toBe(200)
    const resolvedDraft = (await resolvedDraftRes.json()) as { draft: { id: string } }

    const sendRes = await sendMerchantInquiryReplyRoute(
      jsonRequest(`/api/merchant/inquiries/${inquiryAId}/reply-send`, 'POST', {
        draftId: resolvedDraft.draft.id,
        idempotencyKey: 'reply-send-confirmed-0001',
      }),
      { params: Promise.resolve({ inquiryId: inquiryAId }) },
    )
    expect(sendRes.status).toBe(200)
    const receipt = (await sendRes.json()) as {
      outboundMessage: { id: string; status: string; deliveryEnvironment: string; toEmail: string }
      draft: { id: string; status: string; sentVia: string }
    }
    expect(receipt.outboundMessage.status).toBe('QUEUED')
    expect(receipt.outboundMessage.deliveryEnvironment).toBe('SANDBOX_QUEUE')
    expect(receipt.outboundMessage.toEmail).toBe('elena.fischer@nordlicht.example')
    expect(receipt.draft).toMatchObject({ id: resolvedDraft.draft.id, status: 'SENT', sentVia: 'PLATFORM' })

    // 跨租户隔离：Tenant B 无法读取或回复 Tenant A 的询盘
    asMember(TENANT_B, OWNER_B)
    const tenantBInq = await getMerchantInquiryDetailRoute(getRequest(`/api/merchant/inquiries/${inquiryAId}`), {
      params: Promise.resolve({ inquiryId: inquiryAId }),
    })
    expect(tenantBInq.status).toBe(404)
  })

  it('Slice 5（报价与收款请求）：创建/编辑报价明细、同一事务批准签发 quote_version、创建收款请求并如实区分 TEST 沙盒与线下核销', async () => {
    asMember(TENANT_A, OWNER_A)

    const validUntilIso = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString()
    const createQuoteRes = await createMerchantQuoteRoute(
      jsonRequest('/api/merchant/quotes', 'POST', {
        kind: 'QUOTE',
        currency: 'USD',
        locale: 'en',
        inquiryId: inquiryAId,
        incoterm: 'FOB',
        incotermPlace: 'Shenzhen',
        paymentTerms: '30% deposit before production, 70% balance before shipment',
        leadTime: '21 calendar days',
        validUntil: validUntilIso,
        lines: [
          {
            kind: 'ITEM',
            description: 'IP65 Linear Tri-Proof Luminaire 1200mm 40W (TP1200-40W-CS)',
            quantity: '1200',
            unit: 'pcs',
            unitPriceMinor: '1850',
          },
        ],
      }),
    )
    expect(createQuoteRes.status).toBe(201)
    const createdQuote = (await createQuoteRes.json()) as { quote: { id: string; status: string; totalMinor: string; number: string | null } }
    expect(createdQuote.quote.status).toBe('DRAFT')
    expect(createdQuote.quote.number).toBeNull()
    expect(createdQuote.quote.totalMinor).toBe('2220000')
    const quoteId = createdQuote.quote.id

    // 更新草稿加入运费行，验证数据库触发器精确重算 total_minor
    const updateQuoteRes = await updateMerchantQuoteRoute(
      jsonRequest(`/api/merchant/quotes/${quoteId}`, 'PATCH', {
        leadTime: '18 calendar days',
        lines: [
          {
            kind: 'ITEM',
            description: 'IP65 Linear Tri-Proof Luminaire 1200mm 40W (TP1200-40W-CS)',
            quantity: '1200',
            unit: 'pcs',
            unitPriceMinor: '1850',
          },
          {
            kind: 'SHIPPING',
            description: 'Sea freight consolidation to Hamburg Port',
            quantity: '1',
            unit: 'lot',
            unitPriceMinor: '80000',
          },
        ],
      }),
      { params: Promise.resolve({ quoteId }) },
    )
    expect(updateQuoteRes.status).toBe(200)
    const updatedQuote = (await updateQuoteRes.json()) as { quote: { totalMinor: string; lineCount: number } }
    expect(updatedQuote.quote.totalMinor).toBe('2300000')
    expect(updatedQuote.quote.lineCount).toBe(2)

    // 批准并发送报价（SALES 无 quote.send 权限必须被 403 拒绝；OWNER 批准后分配连续编号并同事务写入 quote_version）
    asMember(TENANT_A, SALES_A)
    const salesSendRes = await sendMerchantQuoteRoute(jsonRequest(`/api/merchant/quotes/${quoteId}/send`, 'POST', {}), {
      params: Promise.resolve({ quoteId }),
    })
    expect(salesSendRes.status).toBe(403)

    asMember(TENANT_A, OWNER_A)
    const ownerSendRes = await sendMerchantQuoteRoute(jsonRequest(`/api/merchant/quotes/${quoteId}/send`, 'POST', {}), {
      params: Promise.resolve({ quoteId }),
    })
    expect(ownerSendRes.status).toBe(200)
    const issuedQuote = (await ownerSendRes.json()) as {
      quote: { id: string; status: string; number: string; totalMinor: string; hasIssuedVersion: boolean }
    }
    expect(issuedQuote.quote.status).toBe('SENT')
    expect(issuedQuote.quote.number).toMatch(/^QT-\d{4}-0001$/)
    expect(issuedQuote.quote.totalMinor).toBe('2300000')
    expect(issuedQuote.quote.hasIssuedVersion).toBe(true)

    const quoteDetailRes = await getMerchantQuoteDetailRoute(getRequest(`/api/merchant/quotes/${quoteId}`), {
      params: Promise.resolve({ quoteId }),
    })
    expect(quoteDetailRes.status).toBe(200)

    // 基于已签发报价生成 2 个里程碑（30% 定金 PSP TEST 沙盒 + 70% 尾款白名单付款链接线下核销）
    const expiresAtIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
    const createDepositPrRes = await createPaymentRequestRoute(
      jsonRequest('/api/payment-requests', 'POST', {
        quoteId,
        planMilestones: [
          { seq: 1, kind: 'DEPOSIT', label: '30% Production Deposit', amountMinor: '690000' },
          { seq: 2, kind: 'BALANCE', label: '70% Pre-Shipment Balance', amountMinor: '1610000' },
        ],
        milestoneSeq: 1,
        method: 'PSP',
        pspConnectionId: PSP_CONN_A,
        expiresAt: expiresAtIso,
        idempotencyKey: 'pr-alpha-deposit-0001',
      }),
    )
    expect(createDepositPrRes.status).toBe(201)
    const depositPr = (await createDepositPrRes.json()) as {
      paymentRequest: {
        id: string
        method: string
        provider: string | null
        status: string
        amountMinor: string
        livemode: boolean | null
        settlementEnvironment: string
      }
    }
    expect(depositPr.paymentRequest).toMatchObject({
      method: 'PSP',
      provider: 'PAYPAL',
      status: 'PENDING',
      amountMinor: '690000',
      livemode: false,
      settlementEnvironment: 'PSP_SANDBOX',
    })

    const createBalancePrRes = await createPaymentRequestRoute(
      jsonRequest('/api/payment-requests', 'POST', {
        quoteId,
        milestoneSeq: 2,
        method: 'PAYMENT_LINK',
        paymentLinkLabel: 'Stripe Corporate Invoice Link',
        paymentLinkUrl: 'https://buy.stripe.com/test_alpha_balance_70',
        expiresAt: expiresAtIso,
        idempotencyKey: 'pr-alpha-balance-0002',
      }),
    )
    expect(createBalancePrRes.status).toBe(201)
    const balancePr = (await createBalancePrRes.json()) as {
      paymentRequest: {
        id: string
        method: string
        status: string
        amountMinor: string
        livemode: boolean | null
        settlementEnvironment: string
      }
    }
    expect(balancePr.paymentRequest).toMatchObject({
      method: 'PAYMENT_LINK',
      status: 'PENDING',
      amountMinor: '1610000',
      livemode: null,
      settlementEnvironment: 'OFFLINE_MANUAL',
    })

    // 既有收款状态读取接口 100% 兼容且准确反映 livemode
    const statusReadRes = await getPaymentRequestStatusRoute(getRequest(`/api/payment-requests/${depositPr.paymentRequest.id}/status`), {
      params: Promise.resolve({ requestId: depositPr.paymentRequest.id }),
    })
    expect(statusReadRes.status).toBe(200)
    const statusBody = (await statusReadRes.json()) as { paymentRequest: { id: string; livemode: boolean | null; status: string } }
    expect(statusBody.paymentRequest).toMatchObject({
      id: depositPr.paymentRequest.id,
      livemode: false,
      status: 'PENDING',
    })

    const listPrRes = await listPaymentRequestsRoute(getRequest('/api/payment-requests'))
    expect(listPrRes.status).toBe(200)
    const listPrBody = (await listPrRes.json()) as { paymentRequests: Array<{ id: string }> }
    expect(listPrBody.paymentRequests.map((p) => p.id)).toEqual(expect.arrayContaining([depositPr.paymentRequest.id, balancePr.paymentRequest.id]))

    // 跨租户隔离：Tenant B 看不到 Tenant A 的任何报价单或收款请求
    asMember(TENANT_B, OWNER_B)
    const tenantBQuotes = (await (await listMerchantQuotesRoute(getRequest('/api/merchant/quotes'))).json()) as { quotes: unknown[] }
    expect(tenantBQuotes.quotes).toEqual([])
    const tenantBPrs = (await (await listPaymentRequestsRoute(getRequest('/api/payment-requests'))).json()) as { paymentRequests: unknown[] }
    expect(tenantBPrs.paymentRequests).toEqual([])
  })
})
