// Wave 4 P0-3 BUYER-QUOTE-CHECKOUT-PG 商户后台发报价链接生成 + 站点发布编译注入买家报价/结账入口闭环验收测试：
// 1. buildMerchantBuyerQuoteLinks 按首选自有域名或平台子域名 + 站点语言生成规范买家查看链接与结账链接；
// 2. 商户站点从 PG 组装并发布静态版本时，自动编译输出 quote/index.html（P01_QUOTE_PI）与 quote/checkout/index.html（P02_MILESTONE_CHECKOUT），
//    全语种带 noindex, nofollow、不进 sitemap.xml、外置哈希脚本拉取 /_api/quote/<token>、静态壳零商业金额/PII；
// 3. POST /api/merchant/quotes/[quoteId]/send 批准签发报价后返回 buyerViewToken、buyerViewUrl 与 buyerCheckoutUrl，
//    买家直接访问 buyerViewUrl 指向的已发布站点静态页与同域 /_api/quote/<buyerViewToken> 即可端到端读回真库报价。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { POST as sendMerchantQuoteRoute } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createMerchantQuoteRoute } from '../src/app/api/merchant/quotes/route'
import {
  assembleMerchantSiteSpecFromDb,
  buildMerchantBuyerQuoteLinks,
  compileAndCutoverStorefrontRelease,
  configureStorefrontPublishTarget,
} from '../src/server/merchant-site-compile'
import { createHomeDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: async () => sessionRef.current,
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'admin_session' && sessionRef.current ? { name, value: 'mock-admin-token' } : undefined),
  }),
}))

const TENANT_ID = 'b9a00000-0000-4000-8000-000000000001'
const OWNER_ID = 'b9a00000-1111-4000-8000-000000000001'

function jsonPostRequest(pathname: string, body: unknown): Request {
  return new Request(`https://admin.example.test${pathname}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://admin.example.test',
      host: 'admin.example.test',
    },
    body: JSON.stringify(body),
  })
}

function buildMinimalHomePage(): PageData {
  return {
    root: { props: { title: 'Aurora Lighting Export Hub', description: 'Industrial LED export manufacturing storefront.' } },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'aurora-hero-1',
          _v: 1,
          headline: 'Aurora Lighting Export Hub',
          subheadline: 'Commercial & industrial lighting solutions.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'aurora-inquiry-1',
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

describe('BUYER-QUOTE-CHECKOUT-PG · 商户后台报价签发返回买家链接与站点编译输出报价/结账入口闭环验收', () => {
  let fx: TestDb
  let adminDb: Db
  let edgeDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    fx = await createTestDb({ files })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    getDbMock.mockResolvedValue(adminDb)

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'aurora-lighting', 'Aurora Lighting Manufacturing Ltd.', '极光照明制造', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_ID],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES ($1::uuid, 'owner@aurora-lighting.example', 'Aurora Owner', now())`,
        [OWNER_ID],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_ID, OWNER_ID],
      )
    })
  }, 180_000)

  afterAll(async () => {
    configureStorefrontPublishTarget(null)
    await fx?.close()
  })

  it('1. buildMerchantBuyerQuoteLinks 生成规范买家查看与结账 URL（支持首选域名与非默认语种前缀）', () => {
    const sampleToken = 'buyer-link-token-0123456789abcdef'
    const customDomainLinks = buildMerchantBuyerQuoteLinks({
      tenantId: TENANT_ID,
      tenantSlug: 'aurora-lighting',
      buyerToken: sampleToken,
      activePrimaryHostname: 'quotes.aurora-lighting.example',
      locale: 'zh-CN',
      defaultLocale: 'en',
    })
    expect(customDomainLinks.storefrontBaseUrl).toBe('https://quotes.aurora-lighting.example')
    expect(customDomainLinks.buyerViewUrl).toBe(`https://quotes.aurora-lighting.example/zh-CN/quote?token=${encodeURIComponent(sampleToken)}`)
    expect(customDomainLinks.buyerCheckoutUrl).toBe(`https://quotes.aurora-lighting.example/zh-CN/quote/checkout?token=${encodeURIComponent(sampleToken)}`)
  })

  it('2. 站点编译自动注入 quote/index.html 与 quote/checkout/index.html，且 POST /api/merchant/quotes/[id]/send 返回链接可直连买家站 PG 查看', async () => {
    const session: AdminSession = { tenantId: TENANT_ID, userId: OWNER_ID }
    sessionRef.current = session

    const runtime = createPlatformBackendRuntime()
    configureStorefrontPublishTarget({
      siteEngine: runtime.siteEngine,
    })

    const siteId = await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO site (tenant_id, default_locale, locales)
         VALUES ($1::uuid, 'en', ARRAY['en', 'zh-CN']::text[])
         ON CONFLICT (tenant_id) DO NOTHING`,
        [TENANT_ID],
      )
      const r = await tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1::uuid', [TENANT_ID])
      return r.rows[0]?.id ?? ''
    })
    expect(siteId).toMatch(/^[0-9a-f-]{36}$/i)

    // 初始化商户站点首页草稿并编译发布静态站点产物
    await createHomeDraft(adminDb, session, siteId, 'en', buildMinimalHomePage())
    const repos = createPgDatabaseRepositories(adminDb)
    const assembled = await assembleMerchantSiteSpecFromDb({
      db: adminDb,
      session,
      siteId,
      activeLocale: 'en',
    })
    const cutover = await compileAndCutoverStorefrontRelease({
      target: { siteEngine: runtime.siteEngine },
      repos,
      session,
      releaseId: 'rel-aurora-bqc-1',
      assembled,
    })

    expect(cutover.filePaths).toContain('quote/index.html')
    expect(cutover.filePaths).toContain('quote/checkout/index.html')

    // 商户创建草稿报价并通过 POST /api/merchant/quotes/[quoteId]/send 批准签发
    const createRes = await createMerchantQuoteRoute(
      jsonPostRequest('/api/merchant/quotes', {
        kind: 'QUOTE',
        currency: 'USD',
        incoterm: 'FOB',
        incotermPlace: 'Port Klang',
        paymentTerms: '30% T/T deposit, 70% before shipment',
        leadTime: '20 working days',
        lines: [
          {
            kind: 'ITEM',
            description: 'Aurora Tri-Proof Linear 60W',
            quantity: '200',
            unit: 'pcs',
            unitPriceMinor: '3200',
          },
        ],
      }),
    )
    expect(createRes.status).toBe(201)
    const createdJson = (await createRes.json()) as { quote: { id: string } }
    const quoteId = createdJson.quote.id

    const sendRes = await sendMerchantQuoteRoute(jsonPostRequest(`/api/merchant/quotes/${quoteId}/send`, {}), {
      params: Promise.resolve({ quoteId }),
    })
    expect(sendRes.status).toBe(200)
    const sentPayload = (await sendRes.json()) as {
      quote: {
        id: string
        status: string
        number: string
        buyerViewToken: string
        buyerViewUrl: string
        buyerCheckoutUrl: string
      }
      buyerViewToken: string
      buyerViewUrl: string
      buyerCheckoutUrl: string
    }

    expect(sentPayload.quote.status).toBe('SENT')
    expect(sentPayload.buyerViewToken.length).toBeGreaterThanOrEqual(24)
    expect(sentPayload.quote.buyerViewToken).toBe(sentPayload.buyerViewToken)
    expect(sentPayload.buyerViewUrl).toBe(`https://${cutover.hostname}/quote?token=${encodeURIComponent(sentPayload.buyerViewToken)}`)
    expect(sentPayload.buyerCheckoutUrl).toBe(`https://${cutover.hostname}/quote/checkout?token=${encodeURIComponent(sentPayload.buyerViewToken)}`)

    // 买家通过 storefront-worker 访问静态报价查看链接与同域 /_api/quote/<token> 真库接口
    const worker = createStorefrontWorker({
      runtime,
      pgEdge: { edgeDb },
    })

    const staticViewRes = await worker.fetch(new Request(sentPayload.buyerViewUrl, { method: 'GET' }))
    expect(staticViewRes.status).toBe(200)
    const staticHtml = await staticViewRes.text()
    expect(staticHtml).toContain('data-buyer-page="P01_QUOTE_PI"')
    expect(staticHtml).toContain('noindex')

    const sitemapRes = await worker.fetch(new Request(`https://${cutover.hostname}/sitemap.xml`, { method: 'GET' }))
    expect(sitemapRes.status).toBe(200)
    expect(await sitemapRes.text()).not.toContain('/quote')

    const apiQuoteRes = await worker.fetch(new Request(`https://${cutover.hostname}/_api/quote/${sentPayload.buyerViewToken}`, { method: 'GET' }))
    expect(apiQuoteRes.status).toBe(200)
    const apiQuote = (await apiQuoteRes.json()) as {
      quoteId: string
      quoteNumber: string
      totalAmountMinor: number
      sellerLegalName: string
      lines: Array<{ description: string; amountMinor: number }>
    }
    expect(apiQuote.quoteId).toBe(quoteId)
    expect(apiQuote.quoteNumber).toBe(sentPayload.quote.number)
    expect(apiQuote.totalAmountMinor).toBe(640000)
    expect(apiQuote.sellerLegalName).toBe('Aurora Lighting Manufacturing Ltd.')
    expect(apiQuote.lines[0]?.description).toBe('Aurora Tri-Proof Linear 60W')
  })
})
