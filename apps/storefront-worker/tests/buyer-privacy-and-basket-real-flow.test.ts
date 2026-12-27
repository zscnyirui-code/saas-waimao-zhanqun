// SITE-PRIVACY-REQUEST-REAL: independent acceptance tests for the buyer pages /privacy-center, /inquiry-basket and /oem-odm,
// and for the human check on sites published before its site key was configured.
// The compiled site is published, served by the real storefront server over HTTP, the page's own scripts run in a DOM,
// and requests are stored on the real schema (PGlite). A form the page does not handle itself is posted the way a browser
// would do it, and the test then sees what the buyer sees: the raw answer. Everything is synthetic; no external calls.

import { request as httpRequest } from 'node:http'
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
import { computeDurableInquiryReceiptRef } from '../src/index.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

// querySelector is typed as always finding something: a missing element then fails the test at its first use.
interface DomEl {
  textContent: string | null
  innerHTML: string
  type: string
  name: string
  value: string
  checked: boolean
  required: boolean
  hidden: boolean
  labels: Iterable<DomEl> | null
  appendChild(child: DomEl): DomEl
  checkValidity(): boolean
  click(): void
  closest(sel: string): DomEl | null
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  querySelector(sel: string): DomEl
  querySelectorAll(sel: string): Iterable<DomEl>
}

interface DomWin {
  document: {
    cookie: string
    body: DomEl
    write(html: string): void
    createElement(tag: string): DomEl
    querySelector(sel: string): DomEl
    querySelectorAll(sel: string): Iterable<DomEl>
  }
  location: unknown
  history: unknown
  navigator: unknown
  localStorage: { length: number; key(i: number): string | null; getItem(k: string): string | null; setItem(k: string, v: string): void }
  sessionStorage: unknown
  Event: new (type: string, init?: Record<string, unknown>) => { readonly defaultPrevented: boolean }
  CustomEvent: unknown
  FormData: new (form?: unknown) => Iterable<[string, unknown]>
}

const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => DomWin }

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected a value')
  return value
}

const uid = (n: number) => `b0e00000-3333-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), releaseId: 'rel-buyerprv-a-1', slug: 'buyerprv-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), releaseId: 'rel-buyerprv-b-1', slug: 'buyerprv-b' }
const SELLERS = [SELLER_A, SELLER_B]
type Seller = typeof SELLER_A

const SITE_KEY = '0x4AAAAAAATestTurnstileKey001'
const TWO_FORMS_PATH = '/two-forms'
const API_SCRIPT = /<script\b[^>]*\bsrc="https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js[^"]*"[^>]*>([\s\S]*?)<\/script>/g
const INQUIRY_FORM = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'

let fx: TestDb
let edgeDb: Db
const oldSites = new Map<string, CompiledReleaseArtifact>()
let keyedSite: CompiledReleaseArtifact
const servers: RunningStorefrontServer[] = []

function compileSite(seller: Seller, turnstileSiteKey?: string): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  const contactPage = demo.site.pages.find((page) => page.type === 'CONTACT')
  if (!contactPage) throw new Error('Demo site has no contact page')
  const base = { _v: 1, title: 'Ask us', submitLabel: 'Send', consentText: 'I agree to be contacted.' }
  const twoForms = {
    ...contactPage,
    id: '00000000-0000-4000-8000-00000000d2f2',
    type: 'CUSTOM' as const,
    route: TWO_FORMS_PATH,
    document: {
      schemaVersion: 1,
      locales: Object.fromEntries(
        demo.site.settings.locales.map((locale) => [
          locale,
          {
            root: { props: { title: 'Two forms' } },
            content: [
              { type: 'InquiryForm', props: { ...base, id: 'first-form', extraFields: ['company'], successMessage: 'Received.' } },
              { type: 'ContactForm', props: { ...base, id: 'second-form', showPhone: true, showSubject: true } },
            ],
          },
        ]),
      ),
    },
  }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
    tenantId: seller.tenantId,
    releaseId: seller.releaseId,
    baseUrl: `https://${seller.slug}.sites.neutral-host.test`,
    site: { ...demo.site, pages: [...demo.site.pages, twoForms] },
    buyerPages: {
      brandName: 'Synthetic Lighting',
      legalEntityName: 'Synthetic Lighting Ltd.',
      oemOdm: { industry: 'lighting', processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
      privacyCenter: {
        controllerName: 'Synthetic Lighting Ltd.',
        processorName: 'Storefront platform operator',
        subProcessors: [{ name: 'Hosting', purpose: 'Serve pages', region: 'EU', retentionPolicy: '30 days logs' }],
      },
    },
  })
}

beforeAll(async () => {
  for (const seller of SELLERS) oldSites.set(seller.tenantId, compileSite(seller))
  keyedSite = compileSite(SELLER_A, SITE_KEY)
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const seller of SELLERS) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [seller.tenantId, seller.slug],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'], 'LIVE')`, [
        seller.siteId,
        seller.tenantId,
      ])
    }
  })
}, 120_000)

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fx?.close()
}, 60_000)

async function platformRows<T extends Record<string, unknown>>(sql: string, email: string): Promise<T[]> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, [email])).rows
  })
}

const storedInquiries = (email: string) =>
  platformRows<{
    id: string
    tenant_id: string
    site_id: string | null
    idempotency_key: string
    buyer_name: string
    buyer_company: string | null
    message: string
  }>(`SELECT id, tenant_id, site_id, idempotency_key, buyer_name, buyer_company, message FROM inquiry WHERE buyer_email = $1`, email)

const storedDataRequests = (email: string) =>
  platformRows<{ tenant_id: string; request_type: string; subject_kind: string; status: string }>(
    `SELECT tenant_id, request_type, subject_kind, status FROM data_subject_request WHERE requester_email = $1`,
    email,
  )

const failingDb = () =>
  new Proxy(edgeDb, {
    get(target, prop, receiver) {
      if (prop === 'asPublic') return () => Promise.reject(new Error('database unavailable'))
      return Reflect.get(target, prop, receiver)
    },
  })

interface Answer {
  readonly status: number
  readonly headers: Headers
  readonly text: string
}

async function startStorefront(opts: { siteKey?: string; db?: Db; siteA?: CompiledReleaseArtifact } = {}) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('TURNSTILE_SITE_KEY', undefined)
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const runtime = createPlatformBackendRuntime()
  const targets = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  const hosts = new Map<string, string>()
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    const artifact = (seller === SELLER_A ? opts.siteA : undefined) ?? must(oldSites.get(seller.tenantId))
    await runtime.siteEngine.publishStaticRelease({
      tenantId: seller.tenantId,
      releaseId: seller.releaseId,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: artifact.files,
    })
    targets.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    hosts.set(seller.tenantId, host)
  }
  const server = await startStorefrontServer({
    runtime,
    env: { NODE_ENV: 'test', APP_PROFILE: 'local', ...(opts.siteKey ? { TURNSTILE_SITE_KEY: opts.siteKey } : {}) },
    pgEdge: { edgeDb: opts.db ?? edgeDb, resolveSiteTarget: ({ hostname }) => targets.get(hostname) ?? null },
  })
  servers.push(server)

  const send = async (seller: Seller, path: string, init: { method?: string; headers?: Record<string, string>; body?: string | FormData } = {}) => {
    const host = must(hosts.get(seller.tenantId))
    const packed = new Request(`https://${host}${path}`, { method: init.method ?? 'GET', headers: init.headers, body: init.body })
    const body = init.body === undefined ? undefined : Buffer.from(await packed.arrayBuffer())
    const headers: Record<string, string> = { ...Object.fromEntries(packed.headers), host }
    if (body) Object.assign(headers, { origin: `https://${host}`, 'sec-fetch-site': 'same-origin', 'content-length': String(body.length) })
    return new Promise<Answer>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: server.port, path, method: init.method ?? 'GET', headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          const answerHeaders = new Headers()
          for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) answerHeaders.set(key, String(value))
          resolve({ status: res.statusCode ?? 0, headers: answerHeaders, text: Buffer.concat(chunks).toString('utf8') })
        })
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  return { send }
}
type Storefront = Awaited<ReturnType<typeof startStorefront>>

/** One buyer's browser on one seller's site: cookies and local storage survive from page to page. */
function openBrowser(env: Storefront, seller: Seller = SELLER_A) {
  let last: DomWin | null = null

  /** humanCheck 'passed' adds the token itself; 'widget' only gives one if the served page really carries the widget and its script. */
  async function open(path: string, humanCheck: 'passed' | 'none' | 'widget' = 'passed') {
    const served = await env.send(seller, path)
    expect(served.status).toBe(200)
    const win = new Window({
      url: `https://${seller.slug}.sites.neutral-host.test${path}`,
      settings: {
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
        enableJavaScriptEvaluation: false,
        handleDisabledFileLoadingAsSuccess: true,
      },
    })
    if (last) {
      for (let i = 0; i < last.localStorage.length; i++) {
        const key = must(last.localStorage.key(i))
        win.localStorage.setItem(key, must(last.localStorage.getItem(key)))
      }
      for (const cookie of last.document.cookie.split('; ').filter(Boolean)) win.document.cookie = `${cookie}; Path=/`
    }
    last = win
    const doc = win.document
    doc.write(served.text)

    const addToken = (form: DomEl) => {
      const token = doc.createElement('input')
      token.type = 'hidden'
      token.name = 'cf-turnstile-response'
      token.value = 'test-turnstile-pass'
      form.appendChild(token)
    }
    if (humanCheck === 'passed') for (const form of doc.querySelectorAll(INQUIRY_FORM)) addToken(form)
    if (humanCheck === 'widget' && [...served.text.matchAll(API_SCRIPT)].length > 0) {
      for (const widget of doc.querySelectorAll(`form .cf-turnstile[data-sitekey="${SITE_KEY}"]`)) addToken(widget)
    }

    const answers: Answer[] = []
    const net = { loseNextAnswer: false }
    const resetHumanCheck = vi.fn()
    const pageFetch = async (input: unknown, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
      const target = new URL(String(input), 'https://page.test')
      let body: string | FormData | undefined
      if (typeof init.body === 'string') body = init.body
      else if (init.body instanceof URLSearchParams) body = init.body.toString()
      else if (init.body) {
        body = new FormData()
        for (const [key, value] of init.body as Iterable<[string, unknown]>) if (typeof value === 'string') body.append(key, value)
      }
      const headers = Object.fromEntries(new Headers(init.headers))
      if (init.body instanceof URLSearchParams) headers['content-type'] ??= 'application/x-www-form-urlencoded'
      const answer = await env.send(seller, target.pathname + target.search, { method: init.method ?? 'GET', headers, body })
      answers.push(answer)
      if (net.loseNextAnswer) {
        net.loseNextAnswer = false
        throw new TypeError('Failed to fetch')
      }
      return new Response(answer.text, { status: answer.status, headers: { 'content-type': answer.headers.get('content-type') ?? '' } })
    }
    const globals = {
      document: doc,
      location: win.location,
      history: win.history,
      navigator: win.navigator,
      localStorage: win.localStorage,
      sessionStorage: win.sessionStorage,
      Event: win.Event,
      CustomEvent: win.CustomEvent,
      FormData: win.FormData,
      addEventListener: () => {},
      matchMedia: () => ({ matches: true, addEventListener: () => {} }),
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
      turnstile: { reset: resetHumanCheck },
      fetch: pageFetch,
      Headers,
      URL,
      URLSearchParams,
      crypto: globalThis.crypto,
      setTimeout,
      clearTimeout,
      console,
    }
    const context = { ...globals, window: globals }
    for (const [, src] of served.text.matchAll(/<script\b[^>]*\ssrc="(\/assets\/[^"]+)"/g)) {
      const script = await env.send(seller, must(src))
      expect(script.status).toBe(200)
      runInNewContext(script.text, context, { timeout: 1000 })
    }

    function formView(selector: string) {
      const form = doc.querySelector(selector)
      if (!form) throw new Error(`No form ${selector} on ${path}`)
      const field = (name: string) => {
        const el = form.querySelector(`[name="${name}"]`)
        if (!el) throw new Error(`The form on ${path} has no field "${name}"`)
        return el
      }
      const status = () => form.querySelector('[data-form-status]')
      return {
        form,
        field,
        fill(values: Record<string, string>) {
          for (const [name, value] of Object.entries(values)) {
            field(name).value = value
            field(name).dispatchEvent(new win.Event('input', { bubbles: true }))
            field(name).dispatchEvent(new win.Event('change', { bubbles: true }))
          }
        },
        state: () => status()?.getAttribute('data-state') ?? null,
        statusText: () => (status()?.textContent ?? '').trim(),
        /** Returns null when the page handled the submission, or the raw answer the buyer is left with when it did not. */
        async submit(): Promise<{ status: number; body: string } | null> {
          if (!form.hasAttribute('novalidate') && !form.checkValidity())
            throw new Error(`The browser refuses to submit the form on ${path}: a required field is empty`)
          const before = answers.length
          const ev = new win.Event('submit', { bubbles: true, cancelable: true })
          form.dispatchEvent(ev)
          if (!ev.defaultPrevented) {
            const fields = [...new win.FormData(form)].filter((entry): entry is [string, string] => typeof entry[1] === 'string')
            const answer = await env.send(seller, must(form.getAttribute('action')), {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams(fields).toString(),
            })
            return { status: answer.status, body: answer.text }
          }
          await vi.waitFor(() => expect(answers.length).toBeGreaterThan(before), { timeout: 5000 })
          await vi.waitFor(() => expect(this.state()).toMatch(/^(accepted|error|unconfirmed)$/), { timeout: 5000 })
          return null
        },
      }
    }
    return { doc, win, answers, net, resetHumanCheck, formView }
  }
  return { open }
}

const DSAR_FORM = 'form[data-dsar-form]'

describe('/privacy-center data request', () => {
  it.each([
    { seller: SELLER_A, path: '/privacy-center', option: 0, stored: 'ACCESS', chinese: false },
    { seller: SELLER_A, path: '/zh-CN/privacy-center', option: 1, stored: 'RECTIFICATION', chinese: true },
    { seller: SELLER_B, path: '/privacy-center', option: 2, stored: 'ERASURE', chinese: false },
  ])('$path option $option is stored as $stored for the right seller and the buyer sees a receipt', async ({ seller, path, option, stored, chinese }) => {
    const env = await startStorefront()
    const page = await openBrowser(env, seller).open(path)
    const view = page.formView(DSAR_FORM)
    const email = `${stored.toLowerCase()}@buyer.example.test`
    const choice = must([...view.form.querySelectorAll('select[name="requestType"] option')][option])
    // The visible email field, whatever its name, is where the buyer types.
    view.form.querySelector('input[type="email"]').value = email
    view.field('requestType').value = must(choice.getAttribute('value'))

    expect(await view.submit()).toBeNull()
    expect(await storedDataRequests(email)).toStrictEqual([{ tenant_id: seller.tenantId, request_type: stored, subject_kind: 'BUYER', status: 'RECEIVED' }])
    expect(view.state()).toBe('accepted')
    expect(view.statusText()).toContain(email)
    expect(/[\u4e00-\u9fff]/.test(view.statusText())).toBe(chinese)
  })

  it('when the request cannot be stored the buyer reads a plain message, never success, and keeps what was entered', async () => {
    const env = await startStorefront({ db: failingDb() })
    const page = await openBrowser(env).open('/privacy-center')
    const view = page.formView(DSAR_FORM)
    view.form.querySelector('input[type="email"]').value = 'dsar-outage@buyer.example.test'
    expect(await view.submit()).toBeNull()

    expect(page.answers.at(-1)?.status).toBeGreaterThanOrEqual(500)
    expect(view.state()).toBe('error')
    expect(view.statusText().length).toBeGreaterThan(10)
    expect(view.statusText()).not.toMatch(/[{}]|_failed|_unavailable|internal_error/)
    expect(view.form.querySelector('input[type="email"]').value).toBe('dsar-outage@buyer.example.test')
    expect(await storedDataRequests('dsar-outage@buyer.example.test')).toHaveLength(0)
  })

  it('sending again after the answer got lost stores one request', async () => {
    const env = await startStorefront()
    const page = await openBrowser(env).open('/privacy-center')
    const view = page.formView(DSAR_FORM)
    view.form.querySelector('input[type="email"]').value = 'dsar-retry@buyer.example.test'
    page.net.loseNextAnswer = true
    expect(await view.submit()).toBeNull()
    expect(view.state()).toBe('unconfirmed')

    expect(await view.submit()).toBeNull()
    await vi.waitFor(() => expect(view.state()).toBe('accepted'))
    expect(page.answers.map((answer) => answer.status)).toStrictEqual([202, 202])
    expect(await storedDataRequests('dsar-retry@buyer.example.test')).toHaveLength(1)
  })
})

describe('/privacy-center cookie choice', () => {
  const consentCookie = (cookies: string) => {
    const raw = cookies.split('; ').find((part) => part.startsWith('sp_buyer_consent='))
    return raw ? (JSON.parse(decodeURIComponent(raw.slice('sp_buyer_consent='.length))) as Record<string, unknown>) : null
  }

  it.each([
    { choice: 'allow', analytics: 1, preference: 'analytics_granted', message: 'Analytics preference recorded' },
    { choice: 'decline', analytics: 0, preference: 'essential_only', message: 'Essential cookies only' },
  ])('"$choice" is stored in sp_buyer_consent and still shown after a reload', async ({ choice, analytics, preference, message }) => {
    const browser = openBrowser(await startStorefront())
    const first = await browser.open('/privacy-center')
    expect(consentCookie(first.doc.cookie)).toBeNull()
    expect(first.doc.querySelector('#cookie-status').textContent).toBe('')
    first.doc.querySelector(`[data-cookie-choice="${choice}"]`).click()
    expect(consentCookie(first.doc.cookie)).toMatchObject({ v: 1, n: 1, a: analytics })
    expect(first.doc.querySelector('#cookie-status').textContent).toContain(message)

    const reloaded = await browser.open('/privacy-center')
    expect(reloaded.doc.querySelector('#cookies').getAttribute('data-cookie-preference')).toBe(preference)
    expect(reloaded.doc.querySelector('#cookie-status').textContent).toContain(message)
  })

  it('a later choice replaces the earlier one', async () => {
    const browser = openBrowser(await startStorefront())
    const page = await browser.open('/privacy-center')
    page.doc.querySelector('[data-cookie-choice="allow"]').click()
    page.doc.querySelector('[data-cookie-choice="decline"]').click()
    expect(consentCookie(page.doc.cookie)).toMatchObject({ a: 0 })
    const reloaded = await browser.open('/privacy-center')
    expect(reloaded.doc.querySelector('#cookies').getAttribute('data-cookie-preference')).toBe('essential_only')
  })
})

const CONTACT = { name: 'Clara Hoffmann', message: 'Warehouse project in Hamburg, delivery in May.' }
const OEM_SPECS = { opticalSpec: '60 degree beam, 4000K', driverProtocol: 'DALI-2', targetCerts: 'ENEC and UL' }

/** Puts two products in the basket through the real add links and sets their quantities, then returns the basket page. */
async function openFilledBasket(browser: ReturnType<typeof openBrowser>, humanCheck: 'passed' | 'none' | 'widget' = 'passed') {
  await browser.open('/inquiry-basket?add=HB-150', humanCheck)
  const page = await browser.open('/inquiry-basket?add=DL-12', humanCheck)
  for (const [sku, quantity] of [
    ['HB-150', '250'],
    ['DL-12', '1200'],
  ]) {
    const input = page.doc.querySelector(`[data-basket-item="${sku}"] [data-qty-input]`)
    input.value = must(quantity)
    input.dispatchEvent(new page.win.Event('input', { bubbles: true }))
    input.dispatchEvent(new page.win.Event('change', { bubbles: true }))
  }
  return page
}

const openOem = (browser: ReturnType<typeof openBrowser>, humanCheck: 'passed' | 'none' | 'widget' = 'passed') => browser.open('/oem-odm', humanCheck)

const FORMS = [
  { route: '/inquiry-basket', open: openFilledBasket, extra: {}, wanted: [/HB-150[^\n]*\b250\b/, /DL-12[^\n]*\b1200\b/] },
  { route: '/oem-odm', open: openOem, extra: OEM_SPECS, wanted: Object.values(OEM_SPECS).map((spec) => new RegExp(spec)) },
]

describe.each(FORMS)('$route inquiry form', ({ route, open, extra, wanted }) => {
  const slug = route.slice(1)

  it('asks for consent that is not ticked in advance, and sends nothing without it', async () => {
    const env = await startStorefront()
    const page = await open(openBrowser(env))
    const view = page.formView(INQUIRY_FORM)
    const consent = view.field('consent')
    expect(consent.type).toBe('checkbox')
    expect(consent.checked).toBe(false)
    expect(consent.required).toBe(true)
    expect([...(consent.labels ?? [])].map((label) => label.textContent?.trim()).join('')).not.toBe('')

    view.fill({ ...CONTACT, email: `${slug}-no-consent@buyer.example.test`, ...extra })
    view.form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(page.answers.filter((answer) => answer.status < 300)).toHaveLength(0)
    expect(view.state()).not.toBe('accepted')
    expect(await storedInquiries(`${slug}-no-consent@buyer.example.test`)).toHaveLength(0)
  })

  it('stores the whole inquiry for this seller and shows the receipt number', async () => {
    const env = await startStorefront()
    const page = await open(openBrowser(env))
    const view = page.formView(INQUIRY_FORM)
    const email = `${slug}@buyer.example.test`
    view.fill({ ...CONTACT, email, ...extra })
    view.field('consent').checked = true
    expect(await view.submit()).toBeNull()

    const rows = await storedInquiries(email)
    expect(rows).toHaveLength(1)
    const row = must(rows[0])
    expect(row).toMatchObject({ tenant_id: SELLER_A.tenantId, site_id: SELLER_A.siteId, buyer_name: CONTACT.name })
    for (const text of [new RegExp(CONTACT.message), ...wanted]) expect(row.message).toMatch(text)
    expect(view.state()).toBe('accepted')
    expect(view.statusText()).toContain(computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key }))
    expect(view.statusText()).not.toContain(row.id)
  })

  it('a refusal is a readable message, not success, and keeps what the buyer typed', async () => {
    const env = await startStorefront()
    const page = await open(openBrowser(env), 'none')
    const view = page.formView(INQUIRY_FORM)
    const email = `${slug}-refused@buyer.example.test`
    view.fill({ ...CONTACT, email, ...extra })
    view.field('consent').checked = true
    expect(await view.submit()).toBeNull()

    expect(page.answers.map((answer) => answer.status)).toStrictEqual([403])
    expect(view.state()).toBe('error')
    expect(view.statusText().length).toBeGreaterThan(10)
    expect(view.statusText()).not.toMatch(/[{}]|INQ-/)
    expect(view.field('message').value).toBe(CONTACT.message)
    expect(view.field('email').value).toBe(email)
    expect(await storedInquiries(email)).toHaveLength(0)
  })

  it('sending again after the answer got lost renews the human check and stores one inquiry', async () => {
    const env = await startStorefront()
    const page = await open(openBrowser(env))
    const view = page.formView(INQUIRY_FORM)
    const email = `${slug}-retry@buyer.example.test`
    view.fill({ ...CONTACT, email, ...extra })
    view.field('consent').checked = true
    page.net.loseNextAnswer = true
    expect(await view.submit()).toBeNull()
    expect(view.state()).toBe('unconfirmed')
    expect(view.statusText()).not.toMatch(/INQ-/)
    // A human check token works once, so the retry needs a new one.
    expect(page.resetHumanCheck).toHaveBeenCalled()

    expect(await view.submit()).toBeNull()
    await vi.waitFor(() => expect(view.state()).toBe('accepted'))
    expect(page.answers.map((answer) => answer.status)).toStrictEqual([202, 202])
    expect(await storedInquiries(email)).toHaveLength(1)
  })
})

describe('human check on served pages', () => {
  const widgetsOf = (html: string) => {
    const win = new Window({ settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false } })
    win.document.write(html)
    return [...win.document.querySelectorAll(INQUIRY_FORM)].map((form) =>
      [...form.querySelectorAll('.cf-turnstile')].map((el) => el.getAttribute('data-sitekey')),
    )
  }

  it.each([
    { path: '/inquiry', forms: 1 },
    { path: '/inquiry-basket', forms: 1 },
    { path: '/oem-odm', forms: 1 },
    { path: '/zh-CN/inquiry', forms: 1 },
    { path: TWO_FORMS_PATH, forms: 2 },
  ])('$path of a site published before the key was set gets one widget per form and one script the page may load', async ({ path, forms }) => {
    const env = await startStorefront({ siteKey: SITE_KEY })
    const page = await env.send(SELLER_A, path)
    expect(page.status).toBe(200)
    expect(widgetsOf(page.text)).toStrictEqual(Array.from({ length: forms }, () => [SITE_KEY]))
    const scripts = [...page.text.matchAll(API_SCRIPT)]
    expect(scripts).toHaveLength(1)
    expect(scripts[0]?.[1]?.trim()).toBe('')
    const csp = page.headers.get('content-security-policy') ?? ''
    expect(csp).toMatch(/script-src[^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(csp).toMatch(/frame-src[^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(page.text.trimEnd().endsWith('</html>')).toBe(true)
  })

  it('a form that was published with the widget keeps exactly that one', async () => {
    const env = await startStorefront({ siteKey: SITE_KEY, siteA: keyedSite })
    const page = await env.send(SELLER_A, TWO_FORMS_PATH)
    expect(widgetsOf(page.text)).toStrictEqual([[SITE_KEY], [SITE_KEY]])
    expect(page.text).toBe(keyedSite.files['two-forms/index.html']?.content)
  })

  it('without a key every page is served as published, and with a key pages without an inquiry form are too', async () => {
    const files = must(oldSites.get(SELLER_A.tenantId)).files
    const plain = await startStorefront()
    for (const path of ['/inquiry', '/inquiry-basket', '/oem-odm', TWO_FORMS_PATH]) {
      expect((await plain.send(SELLER_A, path)).text, path).toBe(must(files[`${path.slice(1)}/index.html`]).content)
    }
    const keyed = await startStorefront({ siteKey: SITE_KEY })
    expect((await keyed.send(SELLER_A, '/privacy-center')).text).toBe(must(files['privacy-center/index.html']).content)
  })

  it('/inquiry of an old site can be sent through the added widget and is stored', async () => {
    const env = await startStorefront({ siteKey: SITE_KEY })
    const page = await openBrowser(env).open('/inquiry', 'widget')
    const form = page.doc.querySelector(INQUIRY_FORM)
    const email = 'old-site-inquiry@buyer.example.test'
    for (const [name, value] of Object.entries({ ...CONTACT, email })) form.querySelector(`[name="${name}"]`).value = value
    form.querySelector('[name="consent"]').checked = true
    page.doc.querySelector('[data-action="to-review"]').click()
    form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(page.answers).toHaveLength(1), { timeout: 5000 })

    expect(page.answers[0]?.status).toBe(202)
    expect(await storedInquiries(email)).toHaveLength(1)
    await vi.waitFor(() => expect(page.doc.querySelector('[data-inquiry-ref]').textContent).toMatch(/^INQ-[0-9A-F]{16}$/))
  })

  it.each(FORMS)('$route of an old site can be sent through the added widget and is stored', async ({ route, open, extra }) => {
    const env = await startStorefront({ siteKey: SITE_KEY })
    const page = await open(openBrowser(env), 'widget')
    const view = page.formView(INQUIRY_FORM)
    const email = `old-site-${route.slice(1)}@buyer.example.test`
    view.fill({ ...CONTACT, email, ...extra })
    view.field('consent').checked = true
    expect(await view.submit()).toBeNull()
    expect(view.state()).toBe('accepted')
    expect(await storedInquiries(email)).toHaveLength(1)
  })

  it('a post without a passed check is still refused with 403 and not stored', async () => {
    const env = await startStorefront({ siteKey: SITE_KEY })
    const answer = await env.send(SELLER_A, '/_api/inquiry', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...CONTACT, email: 'unchecked@buyer.example.test', consent: 'on' }).toString(),
    })
    expect(answer.status).toBe(403)
    expect(JSON.parse(answer.text)).toMatchObject({ code: 'forbidden' })
    expect(await storedInquiries('unchecked@buyer.example.test')).toHaveLength(0)
  })
})
