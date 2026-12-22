// D1-DURABLE-RECEIPT-CONTRACT：三步询盘页经同源 Worker 直连仅写 PG/沙盒落库后的隐私保护回执契约联验。
// 覆盖：落库后才显示授权商户可对应的非识别性凭据 receiptRef（INQ-<16 HEX>）、正常重试幂等仅记一笔且回执完全一致、
// 未确认/失败/断网保留预览不造编号、不披露内部编号/联系人/重复身份、保留既有仅写与验证流程、零外发。

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import type { SiteLocale } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { computeDurableInquiryReceiptRef, createStorefrontWorker } from '../src/index.ts'

interface DomLikeEl {
  hidden: boolean
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomLikeEl): DomLikeEl
  click(): void
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomLikeEl | null
}

interface DomLikeDoc {
  createElement(tag: string): DomLikeEl
  querySelector(sel: string): DomLikeEl | null
  querySelectorAll(sel: string): Iterable<DomLikeEl>
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, mime: string): DomLikeDoc }
    Event: new (type: string, init?: Record<string, unknown>) => unknown
  }
}

const uid = (n: number) => `d1d00000-2222-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const SITE_A = uid(11)
const REL_A = 'rel-d1dr-a-1'

const LOCALE_ROUTES: readonly { readonly locale: SiteLocale; readonly file: string; readonly pathname: string }[] = [
  { locale: 'en', file: 'inquiry/index.html', pathname: '/inquiry' },
  { locale: 'zh-CN', file: 'zh-CN/inquiry/index.html', pathname: '/zh-CN/inquiry' },
  { locale: 'zh-TW', file: 'zh-TW/inquiry/index.html', pathname: '/zh-TW/inquiry' },
]

let fx: TestDb
let edgeDb: Db
let artifact: CompiledReleaseArtifact

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')

  const demo = buildDemoCompileInput()
  artifact = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_A,
    baseUrl: 'https://d1dr-a.sites.neutral-host.test',
    releaseId: REL_A,
    site: {
      ...demo.site,
      settings: {
        ...demo.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN', 'zh-TW'],
      },
    },
  })

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
         ($1, 'd1dr-a', 'D1DR Tenant A Ltd', '合成回执甲', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A],
    )
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en','zh-CN','zh-TW'], 'LIVE')`, [
      SITE_A,
      TENANT_A,
    ])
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

async function auditInquiriesByKey(tenantId: string, idempotencyKey: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      id: string
      tenant_id: string
      site_id: string | null
      idempotency_key: string
      buyer_email: string | null
      message: string
    }>(
      `SELECT id, tenant_id, site_id, idempotency_key, buyer_email, message
         FROM inquiry
        WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    )
    return res.rows
  })
}

async function setupPgWorker(opts?: { readonly dbOverride?: Db }) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during D1-DURABLE-RECEIPT-CONTRACT test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const runtime = createPlatformBackendRuntime()
  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'd1dr-a')
  const baseUrlA = `https://${hostA}`

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A,
    trustLevel: 'T2',
    servingState: 'NORMAL',
    files: artifact.files,
  })
  await runtime.adapters.edgeKv.putRoute({
    hostname: hostA,
    tenantId: TENANT_A,
    releaseId: REL_A,
    storagePrefix: `releases/${TENANT_A}/${REL_A}`,
  })

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb: opts?.dbOverride ?? edgeDb,
      resolveSiteTarget: ({ pointer }) => {
        if (pointer.tenantId !== TENANT_A) return null
        return {
          tenantId: TENANT_A,
          siteId: SITE_A,
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `${baseUrlA}/`,
        }
      },
    },
  })

  return { runtime, worker, baseUrlA, externalFetch }
}

function mountInquiryPage(
  file: string,
  pathname: string,
  baseUrl: string,
  fetchImpl: (req: Request) => Promise<Response>,
  opts?: { readonly turnstileToken?: string },
) {
  const html = artifact.files[file]?.content
  if (!html) throw new Error(`Missing compiled inquiry page: ${file}`)
  const domWin = new Window({
    url: `${baseUrl}${pathname}`,
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      enableJavaScriptEvaluation: false,
      handleDisabledFileLoadingAsSuccess: true,
    },
  })
  const doc = new domWin.DOMParser().parseFromString(html, 'text/html')
  const scriptSrcs = [...doc.querySelectorAll('script[src]')].map((s) => s.getAttribute('src') ?? '')
  const inquiryJsSrc = scriptSrcs.find((src) => /^\/assets\/inquiry-flow\.[0-9a-f]+\.js$/.test(src))
  if (!inquiryJsSrc) throw new Error(`Missing inquiry-flow script in ${file}`)
  const inquiryJs = artifact.files[inquiryJsSrc.slice(1)]?.content
  if (!inquiryJs) throw new Error(`Missing asset ${inquiryJsSrc}`)

  const form = doc.querySelector('[data-buyer-inquiry-flow] form')!
  if (opts?.turnstileToken) {
    const hiddenToken = doc.createElement('input')
    hiddenToken.type = 'hidden'
    hiddenToken.name = 'cf-turnstile-response'
    hiddenToken.value = opts.turnstileToken
    form.appendChild(hiddenToken)
  }

  const captured: { url: string; headers: Record<string, string>; body: Record<string, unknown>; status: number; jsonText: string }[] = []
  const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const reqUrl = new URL(url, baseUrl).toString()
    const reqHeaders = new Headers(init?.headers)
    if (!reqHeaders.has('origin')) reqHeaders.set('origin', baseUrl)
    if (!reqHeaders.has('sec-fetch-site')) reqHeaders.set('sec-fetch-site', 'same-origin')
    const rawBody = typeof init?.body === 'string' ? init.body : ''
    const req = new Request(reqUrl, { method: init?.method ?? 'POST', headers: reqHeaders, body: rawBody })
    const res = await fetchImpl(req)
    const cloned = res.clone()
    const jsonText = await cloned.text().catch(() => '')
    const headerRecord: Record<string, string> = {}
    reqHeaders.forEach((v, k) => {
      headerRecord[k] = v
    })
    captured.push({
      url,
      headers: headerRecord,
      body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
      status: res.status,
      jsonText,
    })
    return res
  })

  const win = { location: { pathname }, crypto: globalThis.crypto }
  runInNewContext(inquiryJs, { document: doc, window: win, location: win.location, crypto: globalThis.crypto, fetch: fetchSpy }, { timeout: 1000 })

  const stepEdit = doc.querySelector('[data-step="edit"]')!
  const stepReview = doc.querySelector('[data-step="review"]')!
  const stepSent = doc.querySelector('[data-step="sent"]')!
  const statusEl = doc.querySelector('[data-inquiry-status]')!
  const refEl = doc.querySelector('[data-inquiry-ref]')!
  const toReviewBtn = doc.querySelector('[data-action="to-review"]')!

  const fillValid = (email = 'buyer@durable-receipt.test') => {
    const nameEl = form.querySelector('input[name="name"]')!
    const emailEl = form.querySelector('input[name="email"]')!
    const companyEl = form.querySelector('input[name="company"]')!
    const msgEl = form.querySelector('textarea[name="message"]')!
    const consentEl = form.querySelector('input[name="consent"]')!
    nameEl.value = 'Elena Vance'
    nameEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    emailEl.value = email
    emailEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    companyEl.value = 'Vance Industrial'
    companyEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    msgEl.value = 'Please quote 200 units of highbay lighting.'
    msgEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    consentEl.checked = true
    consentEl.dispatchEvent(new domWin.Event('change', { bubbles: true }))
  }

  const submitForm = async () => {
    form.dispatchEvent(new domWin.Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  return { doc, form, stepEdit, stepReview, stepSent, statusEl, refEl, toReviewBtn, captured, fetchSpy, fillValid, submitForm }
}

describe('D1-DURABLE-RECEIPT-CONTRACT 三步询盘经同源 Worker 落库后的隐私保护回执', () => {
  it.each(LOCALE_ROUTES)('1. [$locale] 三步页经同源 Worker 落库后显示非识别性凭据 receiptRef，正常重试仅记一笔且商户可对应', async ({ file, pathname }) => {
    const env = await setupPgWorker()
    const page = mountInquiryPage(file, pathname, env.baseUrlA, (req) => env.worker.fetch(req), { turnstileToken: 'test-turnstile-pass' })

    page.fillValid(`buyer-${pathname.replace(/\W+/g, '')}@durable.test`)
    page.toReviewBtn.click()
    expect(page.stepReview.hidden).toBe(false)
    expect(page.stepSent.hidden).toBe(true)

    await page.submitForm()
    expect(page.captured).toHaveLength(1)
    const firstCall = page.captured[0]!
    expect(firstCall.headers['x-inquiry-receipt-mode']).toBe('durable-ref')
    expect(firstCall.status).toBe(202)
    const firstJson = JSON.parse(firstCall.jsonText) as Record<string, unknown>
    expect(Object.keys(firstJson).sort()).toStrictEqual(['accepted', 'receiptRef'])
    expect(firstJson.accepted).toBe(true)
    expect(firstJson.receiptRef).toMatch(/^INQ-[0-9A-F]{16}$/)
    expect(firstJson.inquiryId).toBeUndefined()
    expect(firstJson.deduplicated).toBeUndefined()

    const idempotencyKey = String(firstCall.body.idempotencyKey)
    const rowsAfterFirst = await auditInquiriesByKey(TENANT_A, idempotencyKey)
    expect(rowsAfterFirst).toHaveLength(1)
    const persisted = rowsAfterFirst[0]!

    const expectedMerchantRef = computeDurableInquiryReceiptRef({
      tenantId: persisted.tenant_id,
      siteId: persisted.site_id,
      idempotencyKey: persisted.idempotency_key,
    })
    expect(firstJson.receiptRef).toBe(expectedMerchantRef)
    // 凭据不包含内部 ID 或联系人信息
    expect(String(firstJson.receiptRef)).not.toContain(persisted.id)
    expect(String(firstJson.receiptRef)).not.toContain('buyer')

    expect(page.stepSent.hidden).toBe(false)
    expect(page.stepReview.hidden).toBe(true)
    expect(page.refEl.textContent).toBe(expectedMerchantRef)

    // 同一 idempotencyKey 正常重试：HTTP 202 与回执凭据完全一致，真库仍仅 1 行
    await page.submitForm()
    expect(page.captured).toHaveLength(2)
    const retryCall = page.captured[1]!
    expect(String(retryCall.body.idempotencyKey)).toBe(idempotencyKey)
    expect(retryCall.status).toBe(202)
    expect(JSON.parse(retryCall.jsonText)).toStrictEqual(firstJson)
    expect(await auditInquiriesByKey(TENANT_A, idempotencyKey)).toHaveLength(1)

    expect(env.externalFetch).not.toHaveBeenCalled()
    expect(env.runtime.adapters.mail.listInboxForTenant(TENANT_A)).toHaveLength(0)
  })

  it('2. 既有 JSON 调用不带 X-Inquiry-Receipt-Mode 时仍严格返回 202 { accepted: true }', async () => {
    const env = await setupPgWorker()
    const key = `d1dr-legacy-json-${Date.now()}`
    const res = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: env.baseUrlA,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({
          idempotencyKey: key,
          buyerName: 'Legacy Buyer',
          buyerEmail: 'legacy@example.test',
          message: 'Hello',
          consent: true,
          'cf-turnstile-response': 'test-turnstile-pass',
        }),
      }),
    )
    expect(res.status).toBe(202)
    expect(await res.json()).toStrictEqual({ accepted: true })
  })

  it.each([
    { name: '202 缺少 receiptRef', status: 202, body: { accepted: true } },
    { name: '202 伪造非标准 receiptRef', status: 202, body: { accepted: true, receiptRef: 'FAKE-123' } },
    { name: '202 泄露 inquiryId', status: 202, body: { accepted: true, receiptRef: 'INQ-0123456789ABCDEF', inquiryId: uid(99) } },
    { name: '202 泄露 deduplicated', status: 202, body: { accepted: true, receiptRef: 'INQ-0123456789ABCDEF', deduplicated: true } },
    { name: '500 落库失败', status: 500, body: { code: 'internal_error', message: 'Database unavailable' } },
  ])('3. 未确认或异常响应（$name）保留预览，不造编号，不自动重发', async ({ status, body }) => {
    const env = await setupPgWorker()
    const page = mountInquiryPage(
      'inquiry/index.html',
      '/inquiry',
      env.baseUrlA,
      async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      { turnstileToken: 'test-turnstile-pass' },
    )

    page.fillValid()
    page.toReviewBtn.click()
    await page.submitForm()

    expect(page.captured).toHaveLength(1)
    expect(page.stepReview.hidden).toBe(false)
    expect(page.stepSent.hidden).toBe(true)
    expect(page.refEl.textContent).toBe('—')
    expect(page.statusEl.textContent).not.toBe('')
  })

  it('4. 缺少 Turnstile 核验令牌时拒绝落库并保留预览', async () => {
    const env = await setupPgWorker()
    const page = mountInquiryPage('inquiry/index.html', '/inquiry', env.baseUrlA, (req) => env.worker.fetch(req))

    page.fillValid('noturnstile@durable.test')
    page.toReviewBtn.click()
    await page.submitForm()

    expect(page.captured).toHaveLength(1)
    expect(page.captured[0]!.status).toBe(403)
    expect(page.stepReview.hidden).toBe(false)
    expect(page.stepSent.hidden).toBe(true)
    expect(page.refEl.textContent).toBe('—')
    expect(await auditInquiriesByKey(TENANT_A, String(page.captured[0]!.body.idempotencyKey))).toHaveLength(0)
  })
})
