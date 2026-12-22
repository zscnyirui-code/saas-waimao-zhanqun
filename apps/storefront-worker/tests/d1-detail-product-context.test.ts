// D1-DETAIL-PRODUCT-CONTEXT：双语商品详情普通表单经同源 Worker 到授权商户按询盘读回对应商品的隔离真库验收测试。
// 覆盖：两款相近型号独立询价、服务端按 (tenantId, siteId, releaseId, landingPath) 映射绑定、忽略伪造隐藏字段、
// 不从标题/正文/网址猜测、换版复用地址不串款、无商品联系表单不绑商品、保留同意与 Turnstile 验证、公开回执不变、零外发。

import type { TenantContext } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { autoAssignInquiryInDb } from '../../../packages/db-repositories/src/inquiry-auto-assignment.ts'
import { getOwnInquiryProductContextInDb } from '../../../packages/db-repositories/src/own-inquiry-product-context.ts'
import { createStorefrontWorker } from '../src/index.ts'
import type { ResolvedPublishedProductContext } from '../src/types.ts'

const uid = (n: number) => `d1dc0000-1111-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const OWNER_A = uid(21)
const MEMBER_A = uid(31)
const MEMBER_OTHER = uid(32)
const OWNER_B = uid(22)

const PROD_HB150A = uid(101)
const PROD_HB150B = uid(102)

const REL_A1 = 'rel-d1dc-a-1'
const REL_A2 = 'rel-d1dc-a-2'

function ownerCtx(tenantId: string, userId: string): TenantContext {
  return {
    tenantId,
    userId,
    membershipId: `mem-${userId.slice(-2)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${userId.slice(-2)}`,
    ip: '198.51.100.10',
    country: 'US',
  }
}

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let workerDb: Db
let precompiledFiles: CompiledReleaseArtifact['files']

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  workerDb = createEntryDb(fx.appDriver, 'worker')

  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()
  precompiledFiles = renderer.compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_A,
    baseUrl: 'https://d1dc-a.sites.neutral-host.test',
    releaseId: REL_A1,
  }).files

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'd1dc-a', 'D1DC Lighting A Ltd', '合成照明甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
         ($2, 'd1dc-b', 'D1DC Lighting B Ltd', '合成照明乙', 'VN', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
         ($1, 'owner-a@d1dc.test', 'Owner A'),
         ($2, 'sales-a@d1dc.test', 'Sales A'),
         ($3, 'sales-other@d1dc.test', 'Sales Other'),
         ($4, 'owner-b@d1dc.test', 'Owner B')`,
      [OWNER_A, MEMBER_A, MEMBER_OTHER, OWNER_B],
    )
    const memSalesA = uid(41)
    await tx.query(
      `INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
         ($7, $1, $2, 'OWNER', 'ACTIVE'),
         ($8, $1, $3, 'SALES', 'ACTIVE'),
         ($9, $1, $4, 'SALES', 'ACTIVE'),
         ($10, $5, $6, 'OWNER', 'ACTIVE')`,
      [TENANT_A, OWNER_A, MEMBER_A, MEMBER_OTHER, TENANT_B, OWNER_B, uid(40), memSalesA, uid(42), uid(43)],
    )
    await tx.query(`INSERT INTO inquiry_setting (tenant_id, assignment_mode) VALUES ($1, 'ROUND_ROBIN')`, [TENANT_A])
    await tx.query(`INSERT INTO inquiry_assignment_rule (tenant_id, position, membership_id, enabled) VALUES ($1, 0, $2, true)`, [TENANT_A, memSalesA])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en','zh-CN','zh-TW'], 'LIVE')`, [
      SITE_A,
      TENANT_A,
    ])
    await tx.query(
      `INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status) VALUES
         ($1, $3, 'HB-150A', 'HB-150A', 'HB-150A LED 工矿灯 150W', 'hb-150a', 'ACTIVE'),
         ($2, $3, 'HB-150B', 'HB-150B', 'HB-150B LED 工矿灯 150W Pro', 'hb-150b', 'ACTIVE')`,
      [PROD_HB150A, PROD_HB150B, TENANT_A],
    )
  })
}, 60_000)

afterAll(async () => {
  await fx?.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function auditInquiryRow(tenantId: string, idempotencyKey: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      id: string
      tenant_id: string
      site_id: string | null
      viewed_product_ids: string[]
      intake_signals: Record<string, unknown>
    }>(
      `SELECT id, tenant_id, site_id, viewed_product_ids, intake_signals
         FROM inquiry
        WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    )
    return res.rows
  })
}

async function setupWorker(releaseMappings: Readonly<Record<string, Readonly<Record<string, ResolvedPublishedProductContext>>>>) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during D1-DETAIL-PRODUCT-CONTEXT test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const runtime = createPlatformBackendRuntime()
  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'd1dc-a')
  const baseUrlA = `https://${hostA}`

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A1,
    trustLevel: 'T2',
    servingState: 'NORMAL',
    files: precompiledFiles,
  })
  await runtime.adapters.edgeKv.putRoute({
    hostname: hostA,
    tenantId: TENANT_A,
    releaseId: REL_A1,
    storagePrefix: `releases/${TENANT_A}/${REL_A1}`,
  })

  const resolveProductContext = vi.fn(
    (input: { readonly tenantId: string; readonly siteId: string | null; readonly releaseId: string; readonly landingPath: string }) => {
      if (input.tenantId !== TENANT_A || input.siteId !== SITE_A) return null
      return releaseMappings[input.releaseId]?.[input.landingPath] ?? null
    },
  )

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ pointer }) => {
        if (pointer.tenantId !== TENANT_A) return null
        return {
          tenantId: TENANT_A,
          siteId: SITE_A,
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `${baseUrlA}/`,
        }
      },
      resolveProductContext,
    },
  })

  return { runtime, worker, hostA, baseUrlA, resolveProductContext, externalFetch }
}

function makeFormRequest(
  baseUrl: string,
  fields: Readonly<Record<string, string>>,
  opts?: { readonly multipart?: boolean; readonly referer?: string },
): Request {
  const headers: Record<string, string> = {
    origin: baseUrl,
    'sec-fetch-site': 'same-origin',
    'cf-ipcountry': 'DE',
  }
  if (opts?.referer) {
    headers.referer = opts.referer
  }
  if (opts?.multipart) {
    const fd = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      fd.set(k, v)
    }
    return new Request(`${baseUrl}/_api/inquiry`, { method: 'POST', headers, body: fd })
  }
  headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
  return new Request(`${baseUrl}/_api/inquiry`, {
    method: 'POST',
    headers,
    body: new URLSearchParams(fields).toString(),
  })
}

describe('D1-DETAIL-PRODUCT-CONTEXT 双语商品详情询价精准绑定与版本隔离', () => {
  it('1. 两款相近型号双语普通表单经同源 Worker 落库，公开回执保持 { accepted: true }，授权商户按询盘读回精确商品且拒绝未授权/跨租户读回', async () => {
    const env = await setupWorker({
      [REL_A1]: {
        '/products/hb-150a': { productId: PROD_HB150A, productName: 'HB-150A LED High Bay 150W' },
        '/zh-CN/products/hb-150a': { productId: PROD_HB150A, productName: 'HB-150A LED 工矿灯 150W' },
        '/products/hb-150b': { productId: PROD_HB150B, productName: 'HB-150B LED High Bay 150W Pro' },
        '/zh-CN/products/hb-150b': { productId: PROD_HB150B, productName: 'HB-150B LED 工矿灯 150W 专业版' },
      },
    })

    const keyA = `d1dc-model-a-${Date.now()}`
    const keyB = `d1dc-model-b-${Date.now()}`

    const resA = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyA,
        name: 'Clara Weber',
        email: 'clara@nord-light.test',
        message: 'Interested in 500 units.',
        consent: 'on',
        landingPath: '/products/hb-150a?utm_campaign=summer#inquiry',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(resA.status).toBe(202)
    expect(resA.headers.get('set-cookie')).toBeNull()
    expect(await resA.json()).toStrictEqual({ accepted: true })

    const resB = await env.worker.fetch(
      makeFormRequest(
        env.baseUrlA,
        {
          idempotencyKey: keyB,
          name: 'Lin Wei',
          email: 'lin@asia-trade.test',
          message: '想了解 300 台报价。',
          consent: 'on',
          landingPath: '/zh-CN/products/hb-150b',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
        { multipart: true },
      ),
    )
    expect(resB.status).toBe(202)
    expect(resB.headers.get('set-cookie')).toBeNull()
    expect(await resB.json()).toStrictEqual({ accepted: true })

    const [rowA] = await auditInquiryRow(TENANT_A, keyA)
    const [rowB] = await auditInquiryRow(TENANT_A, keyB)
    expect(rowA?.viewed_product_ids).toStrictEqual([PROD_HB150A])
    expect(rowB?.viewed_product_ids).toStrictEqual([PROD_HB150B])
    expect(rowA?.intake_signals.releaseId).toBe(REL_A1)
    expect(rowB?.intake_signals.releaseId).toBe(REL_A1)

    await autoAssignInquiryInDb(workerDb, TENANT_A, rowA!.id)
    await autoAssignInquiryInDb(workerDb, TENANT_A, rowB!.id)

    const ctxA = await getOwnInquiryProductContextInDb(adminDb, TENANT_A, MEMBER_A, rowA!.id)
    const ctxB = await getOwnInquiryProductContextInDb(adminDb, TENANT_A, MEMBER_A, rowB!.id)
    expect(ctxA).toStrictEqual({ inquiryId: rowA!.id, viewedProductIds: [PROD_HB150A] })
    expect(ctxB).toStrictEqual({ inquiryId: rowB!.id, viewedProductIds: [PROD_HB150B] })

    // 未分配同租户销售返回 null
    expect(await getOwnInquiryProductContextInDb(adminDb, TENANT_A, MEMBER_OTHER, rowA!.id)).toBeNull()
    // 跨租户成员拒绝访问
    await expect(getOwnInquiryProductContextInDb(adminDb, TENANT_A, OWNER_B, rowA!.id)).rejects.toMatchObject({ code: 'forbidden' })

    expect(env.externalFetch).not.toHaveBeenCalled()
    expect(env.runtime.adapters.mail.listInboxForTenant(TENANT_A)).toHaveLength(0)
    expect(env.runtime.crmInquiries.listMerchantInquiries(ownerCtx(TENANT_A, OWNER_A), { includeSpam: true })).toHaveLength(0)
  })

  it('2. 忽略客户端伪造隐藏字段 productId / productIds，且不从标题/正文/网址猜测商品', async () => {
    const env = await setupWorker({
      [REL_A1]: {
        '/products/hb-150a': { productId: PROD_HB150A },
      },
    })

    const keyForgedOnDetail = `d1dc-forged-detail-${Date.now()}`
    const res1 = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyForgedOnDetail,
        name: 'Buyer One',
        email: 'one@example.test',
        subject: 'Quote for HB-150B Pro',
        message: 'Please quote HB-150B Pro.',
        productId: PROD_HB150B,
        productIds: PROD_HB150B,
        consent: 'on',
        landingPath: '/products/hb-150a',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(res1.status).toBe(202)
    expect(await res1.json()).toStrictEqual({ accepted: true })

    const [row1] = await auditInquiryRow(TENANT_A, keyForgedOnDetail)
    expect(row1?.viewed_product_ids).toStrictEqual([PROD_HB150A])

    // 未在发布映射中的路径，即使 URL 看似含商品编号且正文/隐藏字段写了型号，也绝不猜测或绑定
    const keyUnmapped = `d1dc-unmapped-${Date.now()}`
    const res2 = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyUnmapped,
        name: 'Buyer Two',
        email: 'two@example.test',
        subject: 'HB-150B',
        message: 'Looking at /products/hb-150b',
        productId: PROD_HB150B,
        consent: 'on',
        landingPath: `/products/${PROD_HB150B}`,
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(res2.status).toBe(202)
    expect(await res2.json()).toStrictEqual({ accepted: true })

    const [row2] = await auditInquiryRow(TENANT_A, keyUnmapped)
    expect(row2?.viewed_product_ids).toStrictEqual([])
  })

  it('3. 换版复用同一地址不串款：REL_A1 绑定 HB-150A，切到 REL_A2 后同一地址绑定 HB-150B', async () => {
    const env = await setupWorker({
      [REL_A1]: {
        '/products/flagship': { productId: PROD_HB150A },
      },
      [REL_A2]: {
        '/products/flagship': { productId: PROD_HB150B },
      },
    })

    const keyR1 = `d1dc-rel1-flagship-${Date.now()}`
    const r1 = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyR1,
        name: 'Buyer R1',
        email: 'r1@example.test',
        message: 'Quote flagship v1.',
        consent: 'on',
        landingPath: '/products/flagship',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(r1.status).toBe(202)

    await env.runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_A,
      releaseId: REL_A2,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: precompiledFiles,
    })
    await env.runtime.adapters.edgeKv.putRoute({
      hostname: env.hostA,
      tenantId: TENANT_A,
      releaseId: REL_A2,
      storagePrefix: `releases/${TENANT_A}/${REL_A2}`,
    })

    const keyR2 = `d1dc-rel2-flagship-${Date.now()}`
    const r2 = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyR2,
        name: 'Buyer R2',
        email: 'r2@example.test',
        message: 'Quote flagship v2.',
        consent: 'on',
        landingPath: '/products/flagship',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(r2.status).toBe(202)

    const [rowR1] = await auditInquiryRow(TENANT_A, keyR1)
    const [rowR2] = await auditInquiryRow(TENANT_A, keyR2)
    expect(rowR1?.viewed_product_ids).toStrictEqual([PROD_HB150A])
    expect(rowR1?.intake_signals.releaseId).toBe(REL_A1)
    expect(rowR2?.viewed_product_ids).toStrictEqual([PROD_HB150B])
    expect(rowR2?.intake_signals.releaseId).toBe(REL_A2)

    await autoAssignInquiryInDb(workerDb, TENANT_A, rowR1!.id)
    await autoAssignInquiryInDb(workerDb, TENANT_A, rowR2!.id)
    expect(await getOwnInquiryProductContextInDb(adminDb, TENANT_A, MEMBER_A, rowR1!.id)).toStrictEqual({
      inquiryId: rowR1!.id,
      viewedProductIds: [PROD_HB150A],
    })
    expect(await getOwnInquiryProductContextInDb(adminDb, TENANT_A, MEMBER_A, rowR2!.id)).toStrictEqual({
      inquiryId: rowR2!.id,
      viewedProductIds: [PROD_HB150B],
    })
  })

  it('4. 无商品联系表单不绑商品，并保留同意与 Turnstile 验证门槛', async () => {
    const env = await setupWorker({
      [REL_A1]: {
        '/products/hb-150a': { productId: PROD_HB150A },
      },
    })

    const keyContact = `d1dc-contact-${Date.now()}`
    const contactRes = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyContact,
        name: 'General Buyer',
        email: 'general@example.test',
        message: 'General partnership inquiry.',
        productId: PROD_HB150A,
        consent: 'on',
        landingPath: '/contact',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(contactRes.status).toBe(202)
    expect(await contactRes.json()).toStrictEqual({ accepted: true })
    const [contactRow] = await auditInquiryRow(TENANT_A, keyContact)
    expect(contactRow?.viewed_product_ids).toStrictEqual([])

    const keyNoConsent = `d1dc-noconsent-${Date.now()}`
    const noConsentRes = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyNoConsent,
        name: 'No Consent',
        email: 'nc@example.test',
        message: 'Hello',
        landingPath: '/products/hb-150a',
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    expect(noConsentRes.status).toBe(422)
    expect(await auditInquiryRow(TENANT_A, keyNoConsent)).toHaveLength(0)

    const keyNoTurnstile = `d1dc-noturnstile-${Date.now()}`
    const noTurnstileRes = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, {
        idempotencyKey: keyNoTurnstile,
        name: 'No Turnstile',
        email: 'nt@example.test',
        message: 'Hello',
        consent: 'on',
        landingPath: '/products/hb-150a',
      }),
    )
    expect(noTurnstileRes.status).toBe(403)
    expect(await auditInquiryRow(TENANT_A, keyNoTurnstile)).toHaveLength(0)
  })
})
