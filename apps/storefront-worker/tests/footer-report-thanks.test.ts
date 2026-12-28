// Footer report: a browser form post gets a thank-you page in the site's language; API callers keep JSON.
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

  await adminDb.asTenant({ tenantId: params.tenantId, actor: 'MEMBER', userId: params.ownerId }, async (tx) => {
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
      `INSERT INTO quote_version (tenant_id, quote_id, document)
       VALUES ($1, $2, '{"seller": "Synthetic Co"}'::jsonb)`,
      [params.tenantId, params.quoteId],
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

async function setupWorker(filesA: CompiledReleaseArtifact['files'] = precompiledFilesA) {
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
    files: filesA,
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
      `INSERT INTO membership (id, tenant_id, user_id, role) VALUES
        ($1, $2, $3, 'OWNER'),
        ($4, $5, $6, 'OWNER')`,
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

const send = (lang: 'form' | 'api', accept?: string) => ({
  method: 'POST',
  headers: {
    'content-type': lang === 'form' ? 'application/x-www-form-urlencoded' : 'application/json',
    ...(accept ? { accept } : {}),
  },
  body:
    lang === 'form'
      ? new URLSearchParams({ category: 'FRAUD', submissionId: crypto.randomUUID() }).toString()
      : JSON.stringify({ category: 'FRAUD', submissionId: crypto.randomUUID() }),
})
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

describe('footer report answer', () => {
  it('shows a browser a short thank-you page and keeps JSON for API callers', async () => {
    const env = await setupWorker()
    const page = await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`, send('form', BROWSER)))
    expect(page.status).toBe(202)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(page.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    const html = await page.text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Thank you')
    for (const request of [send('api', BROWSER), send('form')]) {
      const res = await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`, request))
      expect(await res.json()).toStrictEqual({ accepted: true })
    }
  }, 60_000)

  it("answers in the published site's language", async () => {
    const chinese = Object.fromEntries(
      Object.entries(precompiledFilesA).map(([path, file]) => [
        path,
        path.endsWith('index.html') ? { ...file, content: file.content.replace('<html lang="en"', '<html lang="zh-CN"') } : file,
      ]),
    )
    const env = await setupWorker(chinese)
    const page = await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`, send('form', BROWSER)))
    const html = await page.text()
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('感谢您的反馈')
    const form = await (await env.worker.fetch(new Request(`${env.baseUrlA}/_api/report`))).text()
    expect(form).toContain('<html lang="zh-CN">')
    expect(form).toContain('举报类别')
    expect(form).toContain('提交举报')
  }, 60_000)
})
