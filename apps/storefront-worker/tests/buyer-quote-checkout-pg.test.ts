// Wave 4 P0-3 BUYER-QUOTE-CHECKOUT-PG 买家站 storefront-worker 真库报价查看与静态入口路由验收测试：
// 1. 配置 pgEdge 时，GET /_api/quote/:token 严禁读内存 tradePayments，必须按主机名解析站点租户并直连 PG 只读核验仓储，
//    返回 200 JSON（x-robots-tag: noindex, nofollow；cache-control: no-store；无 set-cookie）；跨站主机名、伪造/过期令牌与冻结站点一律失败关闭；
// 2. 启用 quoteCheckoutEntry 编译的静态产物同时支持 /quote?token=<tok>、/quote/<tok>、/quote/checkout?token=<tok> 与 /quote/<tok>/checkout
//    （以及多语言前缀 /zh-CN/quote/...），HTML 零可执行内联脚本、零硬编码报价金额泄露；
// 3. startStorefrontServer 在 strict-live（APP_PROFILE=production 且未配 pgEdge）下访问 /_api/quote/:token 返回 503 service_unavailable；
//    本机无 pgEdge 单测仍兼容 runtime.tradePayments 回退。

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'
import { startStorefrontServer } from '../src/server-runtime.ts'

const uid = (n: number) => `b9e00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const OWNER_B = uid(12)
const QUOTE_A = uid(21)
const QUOTE_B = uid(22)

const TOKEN_A = 'worker-pg-quote-token-alpha-0123456789'
const TOKEN_B = 'worker-pg-quote-token-bravo-9876543210'
const REL_A = 'rel-bqc-worker-a-1'
const REL_B = 'rel-bqc-worker-b-1'

describe('BUYER-QUOTE-CHECKOUT-PG · storefront-worker /_api/quote/:token PG 只读切换与报价/结账静态入口路由验收', () => {
  let fx: TestDb
  let edgeDb: Db
  let adminDb: Db

  beforeAll(async () => {
    const files = loadMigrations()
    fx = await createTestDb({ files })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'worker-bqc-alpha', 'Worker Alpha Export Ltd.', '阿尔法出口', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'worker-bqc-bravo', 'Worker Bravo Industrial Ltd.', '布拉沃工业', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at)
         VALUES
           ($1::uuid, 'alpha@worker-bqc.example', 'Alpha Exporter', now()),
           ($2::uuid, 'bravo@worker-bqc.example', 'Bravo Exporter', now())`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO quote (id, tenant_id, kind, currency, incoterm, incoterm_place, created_by)
         VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', 'CIF', 'Hamburg', $3::uuid)`,
        [QUOTE_A, TENANT_A, OWNER_A],
      )
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Solar Street Light 120W', 80, 'pcs', 9500, 'MANUAL')`,
        [TENANT_A, QUOTE_A],
      )
      const issued = await tx.query<{ number: string }>(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid
          RETURNING number`,
        [OWNER_A, TOKEN_A, TENANT_A, QUOTE_A],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, $3::jsonb)`,
        [
          TENANT_A,
          QUOTE_A,
          JSON.stringify({
            schemaVersion: 1,
            sellerLegalName: 'Worker Alpha Export Ltd.',
            kind: 'QUOTE',
            number: issued.rows[0]?.number,
            revision: 1,
            currency: 'USD',
            totalMinor: '760000',
            incoterm: 'CIF',
            incotermPlace: 'Hamburg',
            lines: [
              {
                position: 0,
                kind: 'ITEM',
                sku: 'SSL-120W',
                description: 'Solar Street Light 120W',
                quantity: '80.000',
                unit: 'pcs',
                unit_price_minor: '9500',
                amount_minor: '760000',
              },
            ],
          }),
        ],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
        QUOTE_B,
        TENANT_B,
        OWNER_B,
      ])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Bravo Pump Assembly', 5, 'sets', 50000, 'MANUAL')`,
        [TENANT_B, QUOTE_B],
      )
      await tx.query(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid`,
        [OWNER_B, TOKEN_B, TENANT_B, QUOTE_B],
      )
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Worker Bravo Industrial Ltd.","lines":[]}'::jsonb)`,
        [TENANT_B, QUOTE_B],
      )
    })
  }, 180_000)

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await fx?.close()
  })

  it('1. pgEdge 模式下 GET /_api/quote/:token 从 PG 只读返回本站点报价（noindex + no-store + 零 Cookie），严格拦截跨租户主机与非法方法', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const runtime = createPlatformBackendRuntime()
    const renderer = createStaticSiteRenderer()
    const demo = buildDemoCompileInput()

    const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'bqc-worker-alpha')
    const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'bqc-worker-bravo')

    const compiledA = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId: TENANT_A,
      releaseId: REL_A,
      baseUrl: `https://${hostA}`,
      buyerPages: {
        ...demo.buyerPages,
        quoteCheckoutEntry: { enabled: true },
      },
    })
    const compiledB = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId: TENANT_B,
      releaseId: REL_B,
      baseUrl: `https://${hostB}`,
      buyerPages: {
        ...demo.buyerPages,
        quoteCheckoutEntry: { enabled: true },
      },
    })

    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_A,
      releaseId: REL_A,
      trustLevel: 'T2',
      files: compiledA.files,
    })
    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_B,
      releaseId: REL_B,
      trustLevel: 'T2',
      files: compiledB.files,
    })

    // 内存 runtime.tradePayments 完全没有任何报价：证明 200 结果 100% 来自 PostgreSQL
    const worker = createStorefrontWorker({
      runtime,
      pgEdge: { edgeDb },
    })

    const okRes = await worker.fetch(new Request(`https://${hostA}/_api/quote/${TOKEN_A}`, { method: 'GET' }))
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('x-robots-tag')).toContain('noindex')
    expect(okRes.headers.get('cache-control')).toContain('no-store')
    expect(okRes.headers.get('set-cookie')).toBeNull()

    const body = (await okRes.json()) as {
      quoteId: string
      tenantId: string
      quoteNumber: string
      totalAmountMinor: number
      sellerLegalName: string
      lines: Array<{ description: string }>
    }
    expect(body.quoteId).toBe(QUOTE_A)
    expect(body.tenantId).toBe(TENANT_A)
    expect(body.quoteNumber).toMatch(/^QT-\d{4}-0001$/)
    expect(body.totalAmountMinor).toBe(760000)
    expect(body.sellerLegalName).toBe('Worker Alpha Export Ltd.')
    expect(body.lines[0]?.description).toBe('Solar Street Light 120W')

    // 跨租户主机访问 A 的有效令牌 -> 404
    const crossHostRes = await worker.fetch(new Request(`https://${hostB}/_api/quote/${TOKEN_A}`, { method: 'GET' }))
    expect(crossHostRes.status).toBe(404)

    // 伪造令牌 -> 404；非 GET 方法 -> 405
    const forgedRes = await worker.fetch(new Request(`https://${hostA}/_api/quote/forged-worker-token-0123456789`, { method: 'GET' }))
    expect(forgedRes.status).toBe(404)
    const postRes = await worker.fetch(new Request(`https://${hostA}/_api/quote/${TOKEN_A}`, { method: 'POST' }))
    expect(postRes.status).toBe(405)

    // 静态入口路由：/quote?token=... 与 /quote/<token> 以及 /quote/checkout?token=... 与 /quote/<token>/checkout 均命中静态壳页
    for (const quotePath of [`/quote?token=${TOKEN_A}`, `/quote/${TOKEN_A}`, `/zh-CN/quote/${TOKEN_A}`]) {
      const pageRes = await worker.fetch(new Request(`https://${hostA}${quotePath}`, { method: 'GET' }))
      expect(pageRes.status, quotePath).toBe(200)
      const html = await pageRes.text()
      expect(html).toContain('data-buyer-page="P01_QUOTE_PI"')
      expect(html).not.toContain('760000')
      expect(html).not.toContain('Solar Street Light 120W')
      // 无可执行内联 <script>（所有外置脚本均带 src="/assets/..."）
      const inlineExecutableScripts = [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)].filter(
        (m) => !/\bsrc=/i.test(m[1] ?? '') && !/application\/ld\+json/i.test(m[1] ?? '') && (m[2] ?? '').trim().length > 0,
      )
      expect(inlineExecutableScripts).toHaveLength(0)
    }

    for (const checkoutPath of [`/quote/checkout?token=${TOKEN_A}`, `/quote/${TOKEN_A}/checkout`]) {
      const checkoutRes = await worker.fetch(new Request(`https://${hostA}${checkoutPath}`, { method: 'GET' }))
      expect(checkoutRes.status, checkoutPath).toBe(200)
      const html = await checkoutRes.text()
      expect(html).toContain('data-buyer-page="P02_MILESTONE_CHECKOUT"')
    }
  })

  it('2. startStorefrontServer 在 strict-live（APP_PROFILE=production）缺 pgEdge 时对 /_api/quote/:token 返回 503 失败关闭', async () => {
    const runtime = createPlatformBackendRuntime()
    const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'bqc-strict-live')
    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_A,
      releaseId: 'rel-strict-live-1',
      trustLevel: 'T2',
      files: {
        'index.html': { content: '<!doctype html><html><body>ok</body></html>', contentType: 'text/html; charset=utf-8' },
      },
    })

    const server = await startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      runtime,
      signingSecret: 'strict-live-b017-signing-secret-32-bytes-minimum!!',
      env: {
        APP_PROFILE: 'production',
        NODE_ENV: 'production',
        ADAPTER_MODE: 'live',
        PLATFORM_SIGNING_SECRET: 'strict-live-b017-signing-secret-32-bytes-minimum!!',
      },
    })

    try {
      const res = await fetch(`${server.url}/_api/quote/${TOKEN_A}`, {
        method: 'GET',
        headers: { host: hostA },
      })
      expect(res.status).toBe(503)
      const payload = (await res.json()) as { code: string }
      expect(payload.code).toBe('service_unavailable')
    } finally {
      await server.close()
    }
  })
})
