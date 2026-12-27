// D1-TRADE-BLOCK-FORMS: independent acceptance tests for the forms inside the sample checkout, distributor and consultation blocks.
// The published page is loaded from the real storefront worker of a site that uses the human check (Turnstile), the buyer fills
// every field the form shows, the page's own script sends it, and the inquiry is stored on the real schema (PGlite).
// Spec D1 goal: every message a buyer leaves reaches the system; D1-01 forms are inquiry entries; D1-06 stored first, then
// confirmed, and a repeated submission counts once; D1-12 name, email and need.
// Everything is synthetic; no external network calls.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { computeDurableInquiryReceiptRef, createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  readonly tagName: string
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
  checkValidity(): boolean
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

const uid = (n: number) => `b0f00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), membershipId: uid(31), releaseId: 'rel-tradeform-a-1', slug: 'tradeform-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), membershipId: uid(32), releaseId: 'rel-tradeform-b-1', slug: 'tradeform-b' }
const SELLERS = [SELLER_A, SELLER_B]
const CUSTOM_PATH = '/trade-forms'

let fx: TestDb
let edgeDb: Db
let adminDb: Db
const artifacts = new Map<string, CompiledReleaseArtifact>()

const FORMS = [
  { id: 'tf-sample', label: 'sample checkout', type: 'Purchase', props: { _variant: 'sample-checkout', title: 'Order a sample' } },
  { id: 'tf-distributor', label: 'distributor program', type: 'GlobalTrade', props: { _variant: 'distributor-program', title: 'Become a distributor' } },
  ...['sample-request', 'callback', 'book-a-call', 'rfq-wizard', 'modal'].map((variant) => ({
    id: `tf-${variant}`,
    label: `consultation (${variant})`,
    type: 'Consult',
    props: {
      _variant: variant,
      title: 'Talk to us',
      submitLabel: 'Send request',
      consentText: 'I agree to be contacted.',
      successMessage: 'Thank you, we will reply soon.',
      channels: [],
      salesReps: [],
      slots: ['Mon 10:00'],
      wizardSteps: ['Products'],
    },
  })),
]

function compileSite(seller: typeof SELLER_A): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  const contactPage = demo.site.pages.find((page) => page.type === 'CONTACT')
  if (!contactPage) throw new Error('Demo site has no contact page')
  const page = {
    root: { props: { title: 'Trade forms' } },
    content: FORMS.map((form) => {
      const def = FULL_BLOCK_REGISTRY.get(form.type)
      if (!def) throw new Error(`Unknown block ${form.type}`)
      return { type: form.type, props: { ...(def.defaults as Record<string, unknown>), ...form.props, id: form.id, _v: 1 } }
    }),
  }
  const customPage = {
    ...contactPage,
    id: '00000000-0000-4000-8000-00000000d1f2',
    type: 'CUSTOM' as const,
    route: CUSTOM_PATH,
    document: { schemaVersion: 1, locales: Object.fromEntries(demo.site.settings.locales.map((locale) => [locale, page])) },
  }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId: seller.tenantId,
    releaseId: seller.releaseId,
    baseUrl: `https://${seller.slug}.sites.neutral-host.test`,
    turnstileSiteKey: '0x4AAAAAAATestTurnstileKey001',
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

/** Opens the published page and runs the page's own script, as a buyer's browser would. */
async function openForm(env: Awaited<ReturnType<typeof startStorefront>>, blockId: string) {
  const pageRes = await env.worker.fetch(new Request(`${env.urlA}${CUSTOM_PATH}`))
  expect(pageRes.status).toBe(200)
  const html = await pageRes.text()
  const scriptSrc = /<script\b[^>]*\ssrc="(\/assets\/site\.[0-9a-f]+\.js)"/.exec(html)?.[1]
  if (!scriptSrc) throw new Error('No site script on the page')
  const script = await (await env.worker.fetch(new Request(`${env.urlA}${scriptSrc}`))).text()

  const win = new Window({
    url: `${env.urlA}${CUSTOM_PATH}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')
  const form = doc.querySelector(`#${blockId} form[data-inquiry-form]`)
  if (!form) throw new Error(`No inquiry form in ${blockId}`)
  // In a real browser the human check widget adds its hidden answer field inside its own container, and nowhere else.
  for (const container of form.querySelectorAll('[data-turnstile-container][data-sitekey]')) {
    const token = doc.createElement('input')
    token.type = 'hidden'
    token.name = 'cf-turnstile-response'
    token.value = 'test-turnstile-pass'
    container.appendChild(token)
  }

  const answers: { status: number; text: string }[] = []
  const pageFetch = async (input: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const headers = new Headers(init.headers)
    headers.set('origin', env.urlA)
    headers.set('sec-fetch-site', 'same-origin')
    const body = new FormData()
    for (const [key, value] of init.body as Iterable<[string, string]>) body.append(key, value)
    const res = await env.worker.fetch(new Request(new URL(input, env.urlA), { method: init.method ?? 'GET', headers, body }))
    answers.push({ status: res.status, text: await res.clone().text() })
    return res
  }
  const globals = {
    document: doc,
    location: { pathname: CUSTOM_PATH, search: '' },
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    fetch: pageFetch,
    FormData: win.FormData,
    URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })

  return {
    form,
    answers,
    /** Fills every field the buyer can see. */
    fill(email: string, opts: { consent: boolean }) {
      const values: Record<string, string> = {
        name: 'Clara Hoffmann',
        email,
        company: 'Hoffmann Trading',
        phone: '+49 30 5550100',
        quantity: '400',
        message: 'We need warm white fixtures for a hotel.',
      }
      for (const el of form.querySelectorAll('input, textarea')) {
        if (el.type === 'hidden' || el.type === 'radio') continue
        if (el.type === 'checkbox') el.checked = opts.consent
        else el.value = values[el.name] ?? 'Example Street 1, Berlin'
      }
    },
    async submit() {
      const seen = answers.length
      const ev = new win.Event('submit', { bubbles: true, cancelable: true })
      form.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(answers.length, `nothing was sent; the form says: ${form.querySelector('.form-status')?.textContent}`).toBe(seen + 1), {
        timeout: 3000,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
    },
  }
}

describe('Sample, distributor and consultation forms: the inquiry arrives and the buyer gets a receipt', () => {
  it.each(FORMS)('$label: stored for this seller only, and the buyer sees its receipt number', async ({ id }) => {
    const env = await startStorefront()
    const page = await openForm(env, id)
    const email = `${id}@buyer.example.test`
    page.fill(email, { consent: true })
    expect(page.form.checkValidity()).toBe(true)
    await page.submit()

    expect(page.answers[0]).toMatchObject({ status: 202 })
    const rows = await storedInquiries(email)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row).toMatchObject({ tenant_id: SELLER_A.tenantId, site_id: SELLER_A.siteId, buyer_name: 'Clara Hoffmann' })
    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_A.tenantId, SELLER_A.userId)).map((item) => item.id)).toContain(row.id)
    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_B.tenantId, SELLER_B.userId)).map((item) => item.id)).not.toContain(row.id)

    const receiptRef = computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key })
    expect(page.form.querySelector('[role="status"]')?.textContent).toContain(receiptRef)
    expect(page.form.textContent).not.toContain(row.id)
  })

  it.each(FORMS.slice(0, 3))('$label: sending the same form three times stores one inquiry with one receipt', async ({ id }) => {
    const env = await startStorefront()
    const page = await openForm(env, id)
    const email = `replay-${id}@buyer.example.test`
    page.fill(email, { consent: true })
    for (let i = 0; i < 3; i++) await page.submit()
    expect(page.answers.map((answer) => answer.status)).toStrictEqual([202, 202, 202])
    expect(new Set(page.answers.map((answer) => answer.text)).size).toBe(1)
    expect(await storedInquiries(email)).toHaveLength(1)
  })

  it.each(FORMS)('$label: the buyer must agree first; without that nothing is stored and no receipt is shown', async ({ id }) => {
    const env = await startStorefront()
    const page = await openForm(env, id)
    const consent = page.form.querySelector('input[type="checkbox"][name="consent"][required]')
    expect(consent, 'the form asks for consent').not.toBeNull()
    expect(consent!.checked).toBe(false)
    const email = `noconsent-${id}@buyer.example.test`
    page.fill(email, { consent: false })
    expect(page.form.checkValidity()).toBe(false)
    await page.submit()
    expect(page.answers[0]!.status).toBe(422)
    expect(await storedInquiries(email)).toHaveLength(0)
    expect(page.form.textContent).not.toMatch(/INQ-/)
  })
})
