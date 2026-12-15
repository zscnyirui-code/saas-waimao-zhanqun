// BUYER-WORKER-PUBLIC-ENDPOINTS-PG：买家端公开接口真库持久化与页脚举报入口闭环独立锁测。
// 覆盖：GET/HEAD /_api/report 静态表单页（消除 405）、POST /_api/dsar（data_subject_request）、
// POST /_api/subscribe（newsletter 显式同意落库 inquiry）、POST /_api/payments/wire-slip（bank_transfer_claim，
// 凭买家报价令牌 RLS 校验且绝不改写 payment_request.status）；全部租户与载荷均为合成夹具，零外网调用。

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `b5000000-4444-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const OWNER_A = uid(21)
const OWNER_B = uid(22)
const MEMBER_A = uid(31)
const MEMBER_B = uid(32)
const LINK_A = uid(41)
const LINK_B = uid(42)
const QUOTE_A = uid(51)
const QUOTE_B = uid(52)
const PLAN_A = uid(61)
const PLAN_B = uid(62)
const PAY_REQ_A = uid(71)
const PAY_REQ_B = uid(72)
const REL_A = 'rel-buyer-ep-pg-a-1'
const REL_B = 'rel-buyer-ep-pg-b-1'
const BUYER_TOKEN_A = 'buyer-quote-token-alpha-0123456789'
const BUYER_TOKEN_B = 'buyer-quote-token-beta-9876543210'
const SLIP_SHA_A = 'a'.repeat(64)
const SLIP_SHA_B = 'b'.repeat(64)

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let precompiledFilesA: CompiledReleaseArtifact['files']
let precompiledFilesB: CompiledReleaseArtifact['files']
const demoTemplate = buildDemoCompileInput()

async function seedPendingPaymentRequest(params: {
  readonly tenantId: string
  readonly ownerId: string
  readonly linkId: string
  readonly quoteId: string
  readonly planId: string
  readonly paymentRequestId: string
  readonly buyerToken: string
  readonly idemKey: string
}) {
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO payment_link_domain (host, provider_label, enabled)
       VALUES ('pay.example.invalid', 'Synthetic Pay', true)
       ON CONFLICT (host) DO NOTHING`,
    )
    await tx.query(
      `INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
       VALUES ($1, $2, 'URL', 'Deposit Link', 'https://pay.example.invalid/deposit', $3)`,
      [params.linkId, params.tenantId, params.ownerId],
    )
  })

  await adminDb.asTenant({ tenantId: params.tenantId, userId: params.ownerId }, async (tx) => {
    await tx.query(
      `INSERT INTO quote (id, tenant_id, kind, currency, created_by)
       VALUES ($1, $2, 'PROFORMA', 'USD', $3)`,
      [params.quoteId, params.tenantId, params.ownerId],
    )
    await tx.query(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
       VALUES ($1, $2, 0, 'ITEM', 'LED Highbay 150W', 100, 'pcs', 4500, 'MANUAL')`,
      [params.tenantId, params.quoteId],
    )
    await tx.query(
      `UPDATE quote
          SET status = 'SENT',
              approved_by = $1,
              valid_until = now() + interval '7 days',
              public_token_hash = sha256(convert_to($2, 'UTF8'))
        WHERE tenant_id = $3 AND id = $4`,
      [params.ownerId, params.buyerToken, params.tenantId, params.quoteId],
    )
    await tx.query(
      `INSERT INTO quote_version (tenant_id, quote_id, kind, number, revision, currency, total_minor, approved_by, document)
       VALUES ($1, $2, 'PROFORMA', 'PI-2026-0001', 1, 'USD', 450000, $3, '{}'::jsonb)`,
      [params.tenantId, params.quoteId, params.ownerId],
    )
    await tx.query(
      `INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
       VALUES ($1, $2, $3, 'USD', 450000, $4::jsonb, $5)`,
      [
        params.planId,
        params.tenantId,
        params.quoteId,
        JSON.stringify([
          { seq: 1, kind: 'DEPOSIT', label: '30% Deposit', percent_bps: 3000, amount_minor: 135000 },
          { seq: 2, kind: 'BALANCE', label: '70% Balance', percent_bps: 7000, amount_minor: 315000 },
        ]),
        params.ownerId,
      ],
    )
    await tx.query(
      `INSERT INTO payment_request (
         id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label,
         method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by
       ) VALUES (
         $1, $2, $3, $4, 1, 'DEPOSIT', '30% Deposit',
         'PAYMENT_LINK', $5, 'USD', 135000, now() + interval '7 days', $6, $7
       )`,
      [params.paymentRequestId, params.tenantId, params.planId, params.quoteId, params.linkId, params.idemKey, params.ownerId],
    )
  })
}

async function setupWorker() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during buyer public endpoints PG test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const runtime = createPlatformBackendRuntime()
  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'buyer-ep-pg-a')
  const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'buyer-ep-pg-b')
  const baseUrlA = `https://${hostA}`
  const baseUrlB = `https://${hostB}`

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesA,
  })
  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_B,
    releaseId: REL_B,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesB,
  })

  const trustedRegistry = new Map([
    [hostA, { tenantId: TENANT_A, siteId: SITE_A, releaseId: REL_A, canonicalSiteUrl: `${baseUrlA}/` }],
    [hostB, { tenantId: TENANT_B, siteId: SITE_B, releaseId: REL_B, canonicalSiteUrl: `${baseUrlB}/` }],
  ])

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ hostname }) => trustedRegistry.get(hostname) ?? null,
    },
  })

  return { worker, baseUrlA, baseUrlB, externalFetch }
}

beforeAll(async () => {
  const renderer = createStaticSiteRenderer()
  precompiledFilesA = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_A,
    baseUrl: 'https://buyer-ep-pg-a.sites.neutral-host.test',
    releaseId: REL_A,
  }).files
  precompiledFilesB = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_B,
    baseUrl: 'https://buyer-ep-pg-b.sites.neutral-host.test',
    releaseId: REL_B,
  }).files

  const files = loadMigrations()
  expect(files.some((f) => f.name === '0620_e3_payment_request.sql')).toBe(true)
  expect(files.some((f) => f.name === '0930_i5_compliance.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'buyer-ep-a', 'Synthetic Alpha Co', '合成甲公司', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ($2, 'buyer-ep-b', 'Synthetic Beta Co', '合成乙公司', 'VN', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
        ($1, 'owner-a@buyer-ep.example.invalid', 'Owner Alpha'),
        ($2, 'owner-b@buyer-ep.example.invalid', 'Owner Beta')`,
      [OWNER_A, OWNER_B],
    )
    await tx.query(
      `INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
        ($1, $2, $3, 'OWNER', 'ACTIVE'),
        ($4, $5, $6, 'OWNER', 'ACTIVE')`,
      [MEMBER_A, TENANT_A, OWNER_A, MEMBER_B, TENANT_B, OWNER_B],
    )
    await tx.query(
      `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
        ($1, $2, 'en', ARRAY['en'], 'LIVE'),
        ($3, $4, 'en', ARRAY['en'], 'LIVE')`,
      [SITE_A, TENANT_A, SITE_B, TENANT_B],
    )
  })

  await seedPendingPaymentRequest({
    tenantId: TENANT_A,
    ownerId: OWNER_A,
    linkId: LINK_A,
    quoteId: QUOTE_A,
    planId: PLAN_A,
    paymentRequestId: PAY_REQ_A,
    buyerToken: BUYER_TOKEN_A,
    idemKey: 'buyer-ep-payreq-a-0001',
  })
  await seedPendingPaymentRequest({
    tenantId: TENANT_B,
    ownerId: OWNER_B,
    linkId: LINK_B,
    quoteId: QUOTE_B,
    planId: PLAN_B,
    paymentRequestId: PAY_REQ_B,
    buyerToken: BUYER_TOKEN_B,
    idemKey: 'buyer-ep-payreq-b-0001',
  })
}, 120_000)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fx?.close()
}, 60_000)

describe('BUYER-WORKER-PUBLIC-ENDPOINTS-PG: 买家公开端点真库持久化与举报入口闭环', () => {
  it('夹具控制：app_public 仅具最小只写权限，无法 SELECT data_subject_request 与 bank_transfer_claim', async () => {
    const res = await edgeDb.asPublic({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT current_user::text AS role,
                       has_column_privilege(current_user, 'data_subject_request', 'idempotency_key', 'INSERT') AS can_insert_dsar,
                       has_table_privilege(current_user, 'data_subject_request', 'SELECT') AS can_select_dsar,
                       has_column_privilege(current_user, 'bank_transfer_claim', 'slip_storage_key', 'INSERT') AS can_insert_claim,
                       has_table_privilege(current_user, 'bank_transfer_claim', 'SELECT') AS can_select_claim`),
    )
    expect(res.rows).toStrictEqual([
      {
        role: 'app_public',
        can_insert_dsar: true,
        can_select_dsar: false,
        can_insert_claim: true,
        can_select_claim: false,
      },
    ])
  }, 60_000)

  it('GET/HEAD /_api/report 返回 200 HTML5 合规举报表单页且无 Cookie，可直接提交落库 abuse_report', async () => {
    const env = await setupWorker()

    const getRes = await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`, { method: 'GET' }))
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('content-type')).toContain('text/html')
    expect(getRes.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(getRes.headers.get('set-cookie')).toBeNull()
    const html = await getRes.text()
    expect(html).toContain('action="/_api/report"')
    expect(html).toContain('name="category"')
    expect(html).toContain('COUNTERFEIT')

    const submissionMatch = /name="submissionId"\s+value="([0-9a-f-]+)"/i.exec(html)
    expect(submissionMatch?.[1]).toBeTruthy()
    const submissionId = submissionMatch?.[1] ?? ''

    const headRes = await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`, { method: 'HEAD' }))
    expect(headRes.status).toBe(200)
    expect(await headRes.text()).toBe('')

    // 提交该表单页生成的 submissionId 到 POST /_api/report
    const postRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ category: 'COUNTERFEIT', submissionId }).toString(),
      }),
    )
    expect(postRes.status).toBe(202)
    expect(await postRes.json()).toStrictEqual({ accepted: true })

    // 未知主机拒绝
    const unknownRes = await env.worker.fetch(new Request('https://unknown-report.example.test/_api/report', { method: 'GET' }))
    expect(unknownRes.status).toBe(404)
    expect(env.externalFetch).not.toHaveBeenCalled()
  }, 60_000)

  it('POST /_api/dsar 持久化至 data_subject_request，同键幂等、忽略伪造 tenantId 且跨租户隔离', async () => {
    const env = await setupWorker()
    const sharedKey = 'dsar-buyer-idem-0001'

    const payload = {
      tenantId: TENANT_B,
      requestType: 'ERASURE',
      jurisdiction: 'DE',
      requesterName: 'Hannah Koch',
      requesterEmail: 'hannah@koch-lighting.example.invalid',
      details: 'Please erase my inquiry contact data under GDPR.',
      idempotencyKey: sharedKey,
    }

    const r1 = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/dsar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    )
    const r2 = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/dsar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    )
    expect(r1.status).toBe(202)
    expect(r2.status).toBe(202)
    expect(r1.headers.get('set-cookie')).toBeNull()
    expect(await r1.json()).toStrictEqual({ accepted: true })
    expect(await r2.json()).toStrictEqual({ accepted: true })

    // 同键提交至租户 B 独立落库
    const rB = await env.worker.fetch(
      new Request(`${env.baseUrlB}/_api/dsar`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          requestType: 'ACCESS',
          requesterEmail: 'taro@sato.example.invalid',
          idempotencyKey: sharedKey,
        }).toString(),
      }),
    )
    expect(rB.status).toBe(202)

    const rows = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ tenant_id: string; request_type: string; subject_kind: string; status: string; requester_email: string }>(
          `SELECT tenant_id, request_type, subject_kind, status, requester_email
             FROM data_subject_request
            WHERE idempotency_key = $1
            ORDER BY tenant_id ASC`,
          [sharedKey],
        )
      ).rows
    })
    expect(rows).toStrictEqual([
      {
        tenant_id: TENANT_A,
        request_type: 'ERASURE',
        subject_kind: 'BUYER',
        status: 'RECEIVED',
        requester_email: 'hannah@koch-lighting.example.invalid',
      },
      {
        tenant_id: TENANT_B,
        request_type: 'ACCESS',
        subject_kind: 'BUYER',
        status: 'RECEIVED',
        requester_email: 'taro@sato.example.invalid',
      },
    ])

    // 非法类型拒绝
    const badRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/dsar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, requestType: 'DELETE_ALL', idempotencyKey: 'dsar-buyer-invalid-0002' }),
      }),
    )
    expect([400, 422]).toContain(badRes.status)
  }, 60_000)

  it('POST /_api/subscribe 校验显式 marketing_consent 并幂等持久化至 inquiry，缺同意零写入', async () => {
    const env = await setupWorker()

    // 缺少 marketing_consent 必须拒收且零写入
    const missingConsent = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/subscribe`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: 'noconsent@buyer.example.invalid' }).toString(),
      }),
    )
    expect([400, 422]).toContain(missingConsent.status)

    // 真实渲染器表单载荷（FormData: email + marketing_consent=on），重复提交幂等去重
    const makeSubReq = () => {
      const fd = new FormData()
      fd.append('email', 'newsletter@buyer-eu.example.invalid')
      fd.append('marketing_consent', 'on')
      fd.append('landingPath', '/catalog')
      return new Request(`${env.baseUrlA}/_api/subscribe`, {
        method: 'POST',
        headers: { 'cf-ipcountry': 'NL' },
        body: fd,
      })
    }

    const s1 = await env.worker.fetch(makeSubReq())
    const s2 = await env.worker.fetch(makeSubReq())
    expect(s1.status).toBe(202)
    expect(s2.status).toBe(202)
    expect(s1.headers.get('set-cookie')).toBeNull()
    expect(await s1.json()).toStrictEqual({ accepted: true })
    expect(await s2.json()).toStrictEqual({ accepted: true })

    const subRows = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ tenant_id: string; site_id: string | null; buyer_email: string | null; subject: string | null }>(
          `SELECT tenant_id, site_id, buyer_email, subject
             FROM inquiry
            WHERE tenant_id = $1 AND buyer_email IN ('noconsent@buyer.example.invalid', 'newsletter@buyer-eu.example.invalid')`,
          [TENANT_A],
        )
      ).rows
    })
    expect(subRows).toStrictEqual([
      {
        tenant_id: TENANT_A,
        site_id: SITE_A,
        buyer_email: 'newsletter@buyer-eu.example.invalid',
        subject: 'Newsletter Subscription',
      },
    ])
  }, 60_000)

  it('POST /_api/payments/wire-slip 凭买家令牌写入 bank_transfer_claim，重放幂等、错令牌/跨租户拒收且不改写 payment_request.status', async () => {
    const env = await setupWorker()

    const validBody = {
      buyerToken: BUYER_TOKEN_A,
      paymentRequestId: PAY_REQ_A,
      currency: 'USD',
      amountMinor: 135000,
      payerReference: 'TT-2026-ALPHA-001',
      paidOn: '2026-12-15',
      slipStorageKey: `private/${TENANT_A}/slips/wire-001.pdf`,
      slipSha256: SLIP_SHA_A,
      slipMimeType: 'application/pdf',
      slipSizeBytes: 84_210,
    }

    // 1. 合法令牌 + 同租户待付收款单：成功落库并重放幂等
    const w1 = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/payments/wire-slip`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(validBody),
      }),
    )
    const w2 = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/payments/wire-slip`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(validBody),
      }),
    )
    expect(w1.status).toBe(202)
    expect(w2.status).toBe(202)
    expect(w1.headers.get('set-cookie')).toBeNull()
    expect(await w1.json()).toStrictEqual({ accepted: true })

    // 2. 错误令牌拒绝且零写入
    const wrongTokenRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/payments/wire-slip`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...validBody,
          buyerToken: 'wrong-quote-token-value-0000000000',
          slipStorageKey: `private/${TENANT_A}/slips/wire-wrong-token.pdf`,
        }),
      }),
    )
    expect(wrongTokenRes.status).toBe(403)

    // 3. 跨租户攻击（发往 hostA 却指向 TENANT_B 的 paymentRequestId + BUYER_TOKEN_B）：必须被 RLS 拒收
    const crossTenantRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/payments/wire-slip`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...validBody,
          buyerToken: BUYER_TOKEN_B,
          paymentRequestId: PAY_REQ_B,
          slipStorageKey: `private/${TENANT_B}/slips/wire-cross.pdf`,
          slipSha256: SLIP_SHA_B,
        }),
      }),
    )
    expect(crossTenantRes.status).toBe(403)

    // 4. 核对真库：仅存 1 条 SUBMITTED 水单，且 payment_request.status 仍严格为 PENDING（R-005）
    const audit = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const claims = (
        await tx.query<{ tenant_id: string; payment_request_id: string; source: string; status: string; amount_minor: string }>(
          `SELECT tenant_id, payment_request_id, source, status, amount_minor::text
             FROM bank_transfer_claim`,
        )
      ).rows
      const prStatus = (await tx.query<{ status: string }>(`SELECT status FROM payment_request WHERE tenant_id = $1 AND id = $2`, [TENANT_A, PAY_REQ_A]))
        .rows[0]?.status
      return { claims, prStatus }
    })

    expect(audit.claims).toStrictEqual([
      {
        tenant_id: TENANT_A,
        payment_request_id: PAY_REQ_A,
        source: 'BUYER',
        status: 'SUBMITTED',
        amount_minor: '135000',
      },
    ])
    expect(audit.prStatus).toBe('PENDING')
    expect(env.externalFetch).not.toHaveBeenCalled()
  }, 60_000)
})
