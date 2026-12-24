// SITE-INQUIRY-RECEIPT-REAL: independent acceptance tests for the plain inquiry form on the home page, the contact page and a custom page.
// The published page is loaded from the real storefront worker, its own script submits the form, and the inquiry is stored on the real schema (PGlite).
// Expected: once the inquiry is stored the buyer sees success with a receipt number the seller's record can be matched to;
// a refusal or an answer without a receipt is never shown as success, and nothing internal is disclosed.
// Everything is synthetic; no external network calls.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { computeDurableInquiryReceiptRef, createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
}

interface DomDoc {
  createElement(tag: string): DomEl
  querySelector(sel: string): DomEl | null
}

const vitestRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = vitestRequire('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, mime: string): DomDoc }
    Event: new (type: string, init?: Record<string, unknown>) => { readonly defaultPrevented: boolean }
    FormData: new (form?: unknown) => Iterable<[string, string]>
  }
}

const uid = (n: number) => `b0f00000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), membershipId: uid(31), releaseId: 'rel-buyform-a-1', slug: 'buyform-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), membershipId: uid(32), releaseId: 'rel-buyform-b-1', slug: 'buyform-b' }
const SELLERS = [SELLER_A, SELLER_B]
const CUSTOM_PATH = '/request-a-quote'
const RECEIPT_RE = /^INQ-[0-9A-F]{16}$/

let fx: TestDb
let edgeDb: Db
let adminDb: Db
const artifacts = new Map<string, CompiledReleaseArtifact>()

function compileSite(seller: typeof SELLER_A): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  const contactPage = demo.site.pages.find((page) => page.type === 'CONTACT')
  if (!contactPage) throw new Error('Demo site has no contact page')
  const customPage = {
    ...contactPage,
    id: '00000000-0000-4000-8000-00000000d1f1',
    type: 'CUSTOM' as const,
    route: CUSTOM_PATH,
    document: {
      schemaVersion: 1,
      locales: Object.fromEntries(
        demo.site.settings.locales.map((locale) => [
          locale,
          {
            root: { props: { title: 'Request a quote' } },
            content: [
              {
                type: 'ContactForm',
                props: {
                  id: 'custom-page-form',
                  _v: 1,
                  title: 'Request a quote',
                  showPhone: true,
                  showSubject: true,
                  submitLabel: 'Send',
                  consentText: 'I agree to be contacted.',
                },
              },
            ],
          },
        ]),
      ),
    },
  }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId: seller.tenantId,
    releaseId: seller.releaseId,
    baseUrl: `https://${seller.slug}.sites.neutral-host.test`,
    site: { ...demo.site, pages: [...demo.site.pages, customPage] },
  })
}

beforeAll(async () => {
  for (const seller of SELLERS) artifacts.set(seller.tenantId, compileSite(seller))
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const seller of SELLERS) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [seller.tenantId, seller.slug],
      )
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Synthetic Owner')`, [
        seller.userId,
        `owner@${seller.slug}.example.invalid`,
      ])
      await tx.query(`INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'OWNER', 'ACTIVE')`, [
        seller.membershipId,
        seller.tenantId,
        seller.userId,
      ])
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [
        seller.siteId,
        seller.tenantId,
      ])
    }
  })
}, 120_000)

afterAll(async () => {
  await fx?.close()
}, 60_000)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function storedInquiries(buyerEmail: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ id: string; tenant_id: string; site_id: string | null; idempotency_key: string; buyer_name: string; message: string }>(
      `SELECT id, tenant_id, site_id, idempotency_key, buyer_name, message FROM inquiry WHERE buyer_email = $1 ORDER BY tenant_id`,
      [buyerEmail],
    )
    return res.rows
  })
}

async function startStorefront(db: Db = edgeDb) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const runtime = createPlatformBackendRuntime()
  const sites = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  const urls = new Map<string, string>()
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    await runtime.siteEngine.publishStaticRelease({
      tenantId: seller.tenantId,
      releaseId: seller.releaseId,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: artifacts.get(seller.tenantId)!.files,
    })
    sites.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.set(seller.tenantId, `https://${host}`)
  }
  const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb: db, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } })
  return { worker, urlA: urls.get(SELLER_A.tenantId)!, urlB: urls.get(SELLER_B.tenantId)! }
}

/** Opens a published page through the worker and runs the page's own script, as a buyer's browser would. */
async function openPage(env: Awaited<ReturnType<typeof startStorefront>>, path: string, turnstileToken: string | null) {
  const pageRes = await env.worker.fetch(new Request(`${env.urlA}${path}`))
  expect(pageRes.status).toBe(200)
  const html = await pageRes.text()
  const scriptSrc = /<script\b[^>]*\ssrc="(\/assets\/site\.[0-9a-f]+\.js)"/.exec(html)?.[1]
  if (!scriptSrc) throw new Error(`No site script on ${path}`)
  const script = await (await env.worker.fetch(new Request(`${env.urlA}${scriptSrc}`))).text()

  const win = new Window({
    url: `${env.urlA}${path}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')
  const form = doc.querySelector('form[data-inquiry-form]')
  if (!form) throw new Error(`No inquiry form on ${path}`)
  if (turnstileToken) {
    // The human check widget adds this hidden field in a real browser.
    const token = doc.createElement('input')
    token.type = 'hidden'
    token.name = 'cf-turnstile-response'
    token.value = turnstileToken
    form.appendChild(token)
  }

  const answers: { status: number; text: string }[] = []
  const pageFetch = async (input: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const headers = new Headers(init.headers)
    headers.set('origin', env.urlA)
    headers.set('sec-fetch-site', 'same-origin')
    let body: string | FormData
    if (typeof init.body === 'string') {
      body = init.body
    } else {
      body = new FormData()
      for (const [key, value] of init.body as Iterable<[string, string]>) body.append(key, value)
    }
    const res = await env.worker.fetch(new Request(new URL(input, env.urlA), { method: init.method ?? 'GET', headers, body }))
    answers.push({ status: res.status, text: await res.clone().text() })
    return res
  }
  const globals = {
    document: doc,
    location: { pathname: path, search: '' },
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    fetch: pageFetch,
    FormData: win.FormData,
    URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })

  const field = (name: string) => form.querySelector(`[name="${name}"]`)!
  const status = form.querySelector('.form-status')!
  return {
    form,
    field,
    status,
    answers,
    fill(email: string) {
      field('name').value = 'Clara Hoffmann'
      field('email').value = email
      field('message').value = 'Please quote 400 pcs of 150W high-bay fixtures.'
      field('consent').checked = true
    },
    async submit() {
      const ev = new win.Event('submit', { bubbles: true, cancelable: true })
      form.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(status.getAttribute('data-state')).toMatch(/^(accepted|unconfirmed|error)$/), { timeout: 5000 })
    },
  }
}

function postForm(baseUrl: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request(`${baseUrl}/_api/inquiry`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl, 'sec-fetch-site': 'same-origin', ...headers },
    body: new URLSearchParams({
      name: 'Clara Hoffmann',
      message: 'Please quote 400 pcs.',
      consent: 'on',
      'cf-turnstile-response': 'test-turnstile-pass',
      ...fields,
    }).toString(),
  })
}

const DURABLE = { 'x-inquiry-receipt-mode': 'durable-ref' }

describe('Inquiry form on published pages: the buyer gets a real receipt', () => {
  it.each([
    { page: 'home', path: '/' },
    { page: 'contact', path: '/contact' },
    { page: 'custom', path: CUSTOM_PATH },
  ])('$page page: the inquiry is stored, reaches the seller, and the buyer sees success with its receipt number', async ({ page: pageName, path }) => {
    const env = await startStorefront()
    const page = await openPage(env, path, 'test-turnstile-pass')
    const email = `${pageName}@buyer.example.test`
    page.fill(email)
    await page.submit()

    const rows = await storedInquiries(email)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row).toMatchObject({
      tenant_id: SELLER_A.tenantId,
      site_id: SELLER_A.siteId,
      buyer_name: 'Clara Hoffmann',
      message: 'Please quote 400 pcs of 150W high-bay fixtures.',
    })
    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_A.tenantId, SELLER_A.userId)).map((item) => item.id)).toContain(row.id)
    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_B.tenantId, SELLER_B.userId)).map((item) => item.id)).not.toContain(row.id)

    const receiptRef = computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key })
    expect(page.answers).toHaveLength(1)
    expect(page.answers[0]!.status).toBe(202)
    expect(JSON.parse(page.answers[0]!.text)).toStrictEqual({ accepted: true, receiptRef })
    expect(page.status.getAttribute('data-state')).toBe('accepted')
    expect(page.form.textContent).toContain(receiptRef)
    expect(page.form.textContent).not.toContain(row.id)
  })

  it('a refused submission stores nothing, is not shown as success and keeps what the buyer typed', async () => {
    const env = await startStorefront()
    const page = await openPage(env, '/contact', null)
    page.fill('refused@buyer.example.test')
    await page.submit()

    expect(page.answers.map((answer) => answer.status)).toStrictEqual([403])
    expect(await storedInquiries('refused@buyer.example.test')).toHaveLength(0)
    expect(page.status.getAttribute('data-state')).toBe('error')
    expect(page.form.textContent).not.toMatch(/INQ-/)
    expect(page.field('email').value).toBe('refused@buyer.example.test')
    expect(page.field('message').value).toBe('Please quote 400 pcs of 150W high-bay fixtures.')
  })

  it('when storing fails the buyer gets no receipt and no success', async () => {
    const failingDb = new Proxy(edgeDb, {
      get(target, prop, receiver) {
        if (prop === 'asPublic') return () => Promise.reject(new Error('database unavailable'))
        return Reflect.get(target, prop, receiver)
      },
    })
    const env = await startStorefront(failingDb)
    const page = await openPage(env, '/contact', 'test-turnstile-pass')
    page.fill('outage@buyer.example.test')
    await page.submit()

    expect(page.answers).toHaveLength(1)
    expect(page.answers[0]!.status).toBeGreaterThanOrEqual(500)
    expect(page.answers[0]!.text).not.toMatch(/receiptRef|INQ-/)
    expect(await storedInquiries('outage@buyer.example.test')).toHaveLength(0)
    expect(page.status.getAttribute('data-state')).toBe('error')
  })
})

describe('Form post to /_api/inquiry: receipt contract', () => {
  it('replaying the same submission stores one inquiry and repeats the same receipt; another seller has its own record and receipt', async () => {
    const env = await startStorefront()
    const fields = { email: 'replay@buyer.example.test', idempotencyKey: 'buyform-replay-0001', quantity: '400' }
    const bodies: { accepted: boolean; receiptRef: string }[] = []
    for (const baseUrl of [env.urlA, env.urlA, env.urlA, env.urlB]) {
      const res = await env.worker.fetch(postForm(baseUrl, fields, DURABLE))
      expect(res.status).toBe(202)
      bodies.push((await res.json()) as { accepted: boolean; receiptRef: string })
    }
    // Only these two keys: no inquiry id, no quantity, no duplicate flag.
    for (const body of bodies) {
      expect(Object.keys(body).sort()).toStrictEqual(['accepted', 'receiptRef'])
      expect(body.accepted).toBe(true)
      expect(body.receiptRef).toMatch(RECEIPT_RE)
    }
    expect(bodies[1]).toStrictEqual(bodies[0])
    expect(bodies[2]).toStrictEqual(bodies[0])
    expect(bodies[3]!.receiptRef).not.toBe(bodies[0]!.receiptRef)
    expect((await storedInquiries('replay@buyer.example.test')).map((row) => row.tenant_id)).toStrictEqual([SELLER_A.tenantId, SELLER_B.tenantId])
  })

  it('without the receipt header the answer stays { accepted: true }', async () => {
    const env = await startStorefront()
    const res = await env.worker.fetch(postForm(env.urlA, { email: 'plain@buyer.example.test' }))
    expect(res.status).toBe(202)
    expect(await res.json()).toStrictEqual({ accepted: true })
    expect(await storedInquiries('plain@buyer.example.test')).toHaveLength(1)
  })

  it('a bot submission that is dropped without being stored gets no receipt', async () => {
    const env = await startStorefront()
    const res = await env.worker.fetch(postForm(env.urlA, { email: 'bot@buyer.example.test', honeypot: 'https://spam.example' }, DURABLE))
    expect(res.status).toBe(202)
    expect(await res.json()).toStrictEqual({ accepted: true })
    expect(await storedInquiries('bot@buyer.example.test')).toHaveLength(0)
  })
})
