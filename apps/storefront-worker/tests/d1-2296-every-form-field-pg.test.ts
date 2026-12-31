// #2296: what a buyer types into any inquiry form of a published site reaches the inquiry record, field by field, and the message stays the
// buyer's own words; a field the site does not know or a value that is too long is refused before anything is used up or stored.
// The forms are taken from the published pages (not from a list in this file): a new form field without a column makes the first test fail.
// Real migrations (PGlite), real renderer output, real worker with pgEdge. All data is synthetic, nothing leaves the process.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { type FactRecord, factRef } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { computeDurableInquiryReceiptRef, createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  readonly tagName: string
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  closest(sel: string): DomEl | null
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}
interface DomWin {
  readonly document: { write(html: string): void; createElement(tag: string): DomEl; querySelectorAll(sel: string): Iterable<DomEl> }
  readonly location: { readonly pathname: string }
  readonly localStorage: unknown
  readonly FormData: unknown
  readonly Event: new (type: string, init?: Record<string, unknown>) => unknown
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => DomWin }

const uid = (n: number) => `d2960000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER = { tenantId: uid(1), siteId: uid(11), releaseId: 'rel-2296-a', slug: 'forms-2296-a' }
const OTHER = { tenantId: uid(2), siteId: uid(12), releaseId: 'rel-2296-b', slug: 'forms-2296-b' }
const FACT_PRICE = uid(91)
const ADDRESS = 'Industriestr. 14, Gate B\n80331 Munich, Germany'
const SLOT = '15:00 UTC'
const MESSAGE = 'Need photometric files for 250 fixtures.\n\nAddress: ask me later. Slot: any.'
const INQUIRY_FORM = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'

let fx: TestDb
let edgeDb: Db
let files: CompiledReleaseArtifact['files']
let counter = 0

const nextIp = () => {
  counter += 1
  return `10.96.${Math.floor(counter / 250)}.${(counter % 250) + 1}`
}

const TEXTS = { submitLabel: 'Send', consentText: 'I agree to be contacted.', successMessage: 'Received.' }

/** Every block that puts an inquiry form on a page, in every variant that has one, and a newsletter form as a neighbour. */
function formBlocks() {
  const registry = createStaticSiteRenderer().fullBlockRegistry
  const block = (type: string, id: string, props: Record<string, unknown>) => ({
    type,
    props: { ...(registry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
  })
  const consult = (variant: string) =>
    block('Consult', `consult-${variant}`, {
      _variant: variant,
      title: 'Talk to us',
      ...TEXTS,
      channels: [],
      salesReps: [],
      slots: variant === 'book-a-call' ? ['09:30 UTC', SLOT] : [],
      wizardSteps: variant === 'rfq-wizard' ? ['Details', 'Quantity'] : [],
    })
  return [
    block('InquiryForm', 'inquiry-all-fields', { title: 'Ask', ...TEXTS, extraFields: ['company', 'phone', 'country', 'quantity', 'attachment'] }),
    block('ContactForm', 'contact-all-fields', {
      title: 'Write',
      submitLabel: 'Send',
      consentText: 'I agree.',
      showPhone: true,
      showSubject: true,
      showFiles: true,
    }),
    block('InquiryCart', 'cart', { title: 'Basket', emptyText: 'Empty', submitLabel: 'Send', consentText: 'I agree.' }),
    block('Purchase', 'purchase-sample', {
      _variant: 'sample-checkout',
      title: 'Order a sample',
      priceSummary: factRef(FACT_PRICE),
      options: [],
      terms: [],
      steps: [],
      paymentMethods: ['Wire Transfer'],
      hostedCheckoutUrl: 'https://checkout.example/sample',
    }),
    block('GlobalTrade', 'distributor', {
      _variant: 'distributor-program',
      title: 'Become a distributor',
      regions: ['Europe'],
      checkpoints: [],
      configOptions: [],
      certificates: [],
    }),
    ...['modal', 'book-a-call', 'rfq-wizard', 'callback', 'sample-request'].map(consult),
    block('Subscribe', 'news', {}),
  ]
}

function compileSite(): CompiledReleaseArtifact['files'] {
  const demo = buildDemoCompileInput()
  const price: FactRecord = {
    id: FACT_PRICE,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'sample_price',
    value: { t: 'text', text: 'USD 45 / sample kit' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  }
  const page = { root: { props: { title: 'Contact' } }, content: formBlocks() }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId: SELLER.tenantId,
    releaseId: SELLER.releaseId,
    baseUrl: `https://${SELLER.slug}.sites.neutral-host.test`,
    confirmedFacts: new Map([...demo.confirmedFacts, [FACT_PRICE, price]]),
    site: {
      ...demo.site,
      pages: demo.site.pages.map((p) => (p.type === 'CONTACT' ? { ...p, document: { schemaVersion: 1, locales: { en: page, 'zh-CN': page } } } : p)),
    },
    buyerPages: {
      brandName: 'Synthetic Lighting',
      legalEntityName: 'Synthetic Lighting Ltd.',
      oemOdm: { industry: 'lighting', processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
    },
  }).files
}

beforeAll(async () => {
  files = compileSite()
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const seller of [SELLER, OTHER]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [seller.tenantId, seller.slug],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [
        seller.siteId,
        seller.tenantId,
      ])
    }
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

interface Row {
  tenant_id: string
  site_id: string
  idempotency_key: string
  buyer_name: string
  buyer_email: string
  buyer_phone: string | null
  buyer_company: string | null
  buyer_country: string | null
  subject: string | null
  shipping_address: string | null
  preferred_call_time: string | null
  message: string
  quantity: string | null
}

const rows = (where = 'true', params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<Row>(
      `SELECT tenant_id, site_id, idempotency_key, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country::text AS buyer_country, subject,
              shipping_address, preferred_call_time, message, intake_signals->>'requestedQuantity' AS quantity
         FROM inquiry WHERE ${where} ORDER BY received_at, id`,
      params,
    )
    // a form post carries line breaks as CR LF; that is the transport, not the buyer's words
    return res.rows.map((row) => ({ ...row, message: row.message.replaceAll('\r\n', '\n') }))
  })

async function start(mode: 'database' | 'memory' = 'database') {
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
  const targets = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  const urls: string[] = []
  for (const seller of [SELLER, OTHER]) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    await runtime.siteEngine.publishStaticRelease({ tenantId: seller.tenantId, releaseId: seller.releaseId, trustLevel: 'T2', servingState: 'NORMAL', files })
    targets.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.push(`https://${host}`)
  }
  const verifyToken = vi.spyOn(runtime.adapters.turnstile, 'verifyToken')
  const readFile = vi.spyOn(runtime.adapters.storage, 'getObject')
  const worker = createStorefrontWorker(
    mode === 'memory' ? { runtime } : { runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => targets.get(hostname) ?? null } },
  )
  const baseUrl = urls[0] ?? ''
  const post = (body: string | FormData | URLSearchParams, headers: Record<string, string> = {}, ip = nextIp()) =>
    worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: { origin: baseUrl, referer: `${baseUrl}/contact`, 'cf-connecting-ip': ip, 'x-inquiry-receipt-mode': 'durable-ref', ...headers },
        body,
      }),
    )
  return { runtime, worker, baseUrl, otherUrl: urls[1] ?? '', post, verifyToken, readFile }
}
type Env = Awaited<ReturnType<typeof start>>

const URLENCODED = { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }
const JSON_TYPE = { 'content-type': 'application/json' }

const openDom = async (env: Env, path: string) => {
  const res = await env.worker.fetch(new Request(`${env.baseUrl}${path}`))
  expect(res.status, path).toBe(200)
  const html = await res.text()
  const win = new Window({
    url: `${env.baseUrl}${path}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  win.document.write(html)
  return { win, html, forms: [...win.document.querySelectorAll(INQUIRY_FORM)] }
}

/** What the buyer types, by field name of the form. A name that is missing here is a field nobody decided where to store. */
const TYPED: Readonly<Record<string, string>> = {
  name: 'Clara Meyer',
  phone: '+49 30 5550101',
  company: 'Lichtwerk GmbH',
  country: 'Germany',
  quantity: '250',
  subject: 'Sample request',
  address: ADDRESS,
  slot: SLOT,
  message: MESSAGE,
}
/** Left empty on purpose: the file picker without a file, and the trap field only a bot fills. */
const LEFT_EMPTY = new Set(['attachments', 'website'])

const label = (form: DomEl) => {
  const holder = form.closest('section[id]') ?? form.closest('dialog')
  return `${holder?.getAttribute('id') ?? form.getAttribute('id') ?? 'form'}`
}
const controls = (form: DomEl) => [...form.querySelectorAll('input[name], textarea[name], select[name]')]

/** Fills a rendered form like a buyer; the spec fields of the OEM page are the only ones without a column (see the page-script test). */
function fill(form: DomEl, email: string): Record<string, string> {
  const sent: Record<string, string> = {}
  for (const el of controls(form)) {
    const name = el.getAttribute('name') ?? ''
    if (name === 'consent') {
      el.checked = true
      sent.consent = 'on'
    } else if (name === 'email') sent.email = el.value = email
    else if (LEFT_EMPTY.has(name)) sent[name] = ''
    else if (el.getAttribute('data-spec') !== null) sent[name] = el.value = `spec ${name}`
    else if (TYPED[name] === undefined) throw new Error(`The form "${label(form)}" has a field "${name}" that no inquiry column is known for`)
    else if (el.getAttribute('type') === 'radio') {
      if (el.getAttribute('value') !== TYPED[name]) continue
      el.checked = true
      sent[name] = TYPED[name]
    } else sent[name] = el.value = TYPED[name]
  }
  return sent
}

const expectedRow = (sent: Readonly<Record<string, string>>, message = MESSAGE) => ({
  tenant_id: SELLER.tenantId,
  site_id: SELLER.siteId,
  buyer_name: sent.name,
  buyer_email: sent.email,
  buyer_phone: sent.phone ?? null,
  buyer_company: sent.company ?? null,
  buyer_country: sent.country ? 'DE' : null,
  subject: sent.subject ?? null,
  shipping_address: sent.address ?? null,
  preferred_call_time: sent.slot ?? null,
  quantity: sent.quantity ?? null,
  message,
})

const FORMS_ON_CONTACT = [
  'inquiry',
  'contact-all-fields',
  'cart',
  'purchase-sample',
  'distributor',
  'consult-modal',
  'consult-book-a-call',
  'consult-rfq-wizard',
  'consult-callback',
  'consult-sample-request',
]

/** The same fields as JSON: consent and the quantity are typed, the empty controls are left out. */
const asJson = (sent: Readonly<Record<string, string>>) => {
  const { attachments: _a, website: _w, ...rest } = sent
  return { ...rest, consent: true, landingPath: '/contact', ...(rest.quantity ? { requestedQuantity: Number(rest.quantity) } : {}) }
}

describe('every inquiry form of a published site', () => {
  it('the contact page holds each form once, and between them they ask for every field', async () => {
    const env = await start()
    const { forms } = await openDom(env, '/contact')
    expect(forms.map(label)).toEqual(FORMS_ON_CONTACT)
    const names = new Set(forms.flatMap((form) => controls(form).map((el) => el.getAttribute('name'))))
    expect([...names].sort()).toEqual([
      'address',
      'attachments',
      'company',
      'consent',
      'country',
      'email',
      'message',
      'name',
      'phone',
      'quantity',
      'slot',
      'subject',
    ])
  })

  it.each([
    { transport: 'a plain form post (no JavaScript)', key: 'plain' },
    { transport: 'the multipart post of the page script', key: 'multipart' },
    { transport: 'the JSON payload next to files', key: 'payload' },
    { transport: 'a JSON post', key: 'json' },
  ])(
    'stores every field of every form in its own column, message unchanged, by $transport',
    async ({ key }) => {
      const env = await start()
      const pages = ['/contact', '/inquiry', '/inquiry-basket']
      let posted = 0
      for (const path of pages) {
        const { forms } = await openDom(env, path)
        for (const form of forms) {
          posted += 1
          const what = `${path} ${label(form)}`
          const sent = fill(form, `${key}-${posted}@buyer.example.test`)
          const idempotencyKey = `2296-${key}-${String(posted).padStart(12, '0')}`
          const proof = { 'cf-turnstile-response': 'test-turnstile-pass' }
          const from = { referer: `${env.baseUrl}${path}` }
          let res: Response
          if (key === 'plain') {
            const typed = Object.fromEntries(Object.entries({ ...sent, ...proof }).map(([name, value]) => [name, value.replaceAll('\n', '\r\n')]))
            res = await env.post(new URLSearchParams(typed).toString(), { ...URLENCODED, ...from })
          } else if (key === 'json') res = await env.post(JSON.stringify({ ...asJson(sent), ...proof, idempotencyKey }), { ...JSON_TYPE, ...from })
          else {
            const body = new FormData()
            if (key === 'payload') body.append('payload', JSON.stringify({ ...asJson(sent), ...proof, idempotencyKey }))
            else {
              // the page script takes an empty file picker out; the trap field is the basket page's own and never sent by this script
              const { attachments: _a, website: _w, ...rest } = sent
              for (const [name, value] of Object.entries({ ...rest, ...proof, idempotencyKey })) body.append(name, value)
            }
            res = await env.post(body, key === 'payload' ? { 'x-inquiry-attachments': '1', ...from } : from)
          }
          expect(`${what}: ${res.status} ${await res.text()}`).toMatch(/: 202 \{"accepted":true,"receiptRef":"INQ-[0-9A-F]{16}"\}$/)
          const stored = await rows('buyer_email = $1', [sent.email])
          expect(stored, what).toHaveLength(1)
          expect(stored[0], what).toMatchObject(expectedRow(sent))
        }
      }
      expect(posted).toBe(FORMS_ON_CONTACT.length + 2)
    },
    60_000,
  )

  it('the script of each page sends its form so that the buyer gets a receipt for the stored inquiry', async () => {
    const env = await start()
    let sentForms = 0
    for (const path of ['/contact', '/inquiry', '/inquiry-basket', '/oem-odm']) {
      const count = (await openDom(env, path)).forms.length
      for (let index = 0; index < count; index += 1) {
        const { win, html, forms } = await openDom(env, path)
        const form = forms[index]
        if (!form) throw new Error(`No form ${index} on ${path}`)
        const what = `${path} ${label(form)}`
        const token = win.document.createElement('input')
        const answers: { status: number; text: string }[] = []
        const pageFetch = async (input: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
          let body: string | FormData
          if (typeof init.body === 'string') body = init.body
          else {
            const copy = new FormData()
            for (const [name, value] of init.body as Iterable<[string, string]>) copy.append(name, value)
            body = copy
          }
          expect(new URL(input, env.baseUrl).pathname).toBe('/_api/inquiry')
          const res = await env.post(body, { ...Object.fromEntries(new Headers(init.headers)), referer: `${env.baseUrl}${path}` })
          answers.push({ status: res.status, text: await res.clone().text() })
          return res
        }
        const globals: Record<string, unknown> = {
          document: win.document,
          location: win.location,
          localStorage: win.localStorage,
          navigator: {},
          addEventListener: () => {},
          matchMedia: () => ({ matches: true }),
          setTimeout,
          clearTimeout,
          fetch: pageFetch,
          FormData: win.FormData,
          URLSearchParams,
          URL,
          crypto: globalThis.crypto,
        }
        globals.window = globals
        for (const [, attrs = '', inline = ''] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
          if (/type="application\/(?:ld\+)?json"/.test(attrs)) continue
          const src = /\bsrc="(\/[^"]+)"/.exec(attrs)?.[1]
          const code = src ? await (await env.worker.fetch(new Request(`${env.baseUrl}${src}`))).text() : inline
          if (code.trim() && !/type="module"/.test(attrs)) runInNewContext(code, globals, { timeout: 2000 })
        }
        sentForms += 1
        const sent = fill(form, `script-${sentForms}@buyer.example.test`)
        token.type = 'hidden'
        token.name = 'cf-turnstile-response'
        token.value = 'test-turnstile-pass'
        form.appendChild(token)
        form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
        await vi.waitFor(() => expect(answers, what).toHaveLength(1), { timeout: 5000 })

        const stored = await rows('buyer_email = $1', [sent.email])
        expect(`${what}: ${answers[0]?.status} ${answers[0]?.text}`).toMatch(/: 202 /)
        expect(stored, what).toHaveLength(1)
        const specs = [...form.querySelectorAll('[data-spec]')].map((el) => `${el.getAttribute('data-spec')}: ${el.value}`)
        // the page itself writes the answers to a merchant's OEM questions under the message; the server adds nothing
        expect(stored[0], what).toMatchObject(expectedRow(sent, [MESSAGE, ...specs].join('\n')))
        const row = stored[0] as Row
        expect(JSON.parse(answers[0]?.text ?? '{}'), what).toStrictEqual({
          accepted: true,
          receiptRef: computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key }),
        })
      }
    }
    expect(sentForms).toBe(FORMS_ON_CONTACT.length + 3)
  }, 60_000)

  it('repeating a submission, also at the same time, keeps the first address and call time once; the other seller gets nothing', async () => {
    const env = await start()
    const ip = nextIp()
    const send = (address: string, slot: string) =>
      env.post(
        new URLSearchParams({
          idempotencyKey: 'replay-2296-address-01',
          name: 'Clara',
          email: 'replay@buyer.example.test',
          address,
          slot,
          message: MESSAGE,
          consent: 'on',
          tenantId: OTHER.tenantId,
          siteId: OTHER.siteId,
          'cf-turnstile-response': 'test-turnstile-pass',
        }).toString(),
        URLENCODED,
        ip,
      )
    const first = await send(ADDRESS, SLOT)
    const again = await Promise.all([send(ADDRESS, SLOT), send('Other street 1', '09:30 UTC'), send('Other street 2', SLOT)])
    const bodies = await Promise.all([first, ...again].map(async (res) => `${res.status} ${await res.text()}`))
    expect(new Set(bodies).size).toBe(1)
    expect(bodies[0]).toMatch(/^202 .*INQ-/)
    const stored = await rows('buyer_email = $1', ['replay@buyer.example.test'])
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ tenant_id: SELLER.tenantId, shipping_address: ADDRESS, preferred_call_time: SLOT, message: MESSAGE })
    expect(await rows('tenant_id = $1', [OTHER.tenantId])).toHaveLength(0)
  })
})

type Case = { readonly field: string; readonly value: unknown; readonly named?: RegExp }
const named = (c: Case) => c.named ?? new RegExp(c.field, 'i')

const FORM_CASES: readonly Case[] = [
  { field: 'voltage', value: '230V' },
  // the newsletter form next to the inquiry form has this field; it is still no inquiry field
  { field: 'marketing_consent', value: 'on' },
  { field: 'extraFields', value: 'incoterm=CIF' },
  { field: 'Address', value: 'Industriestr. 14' },
  { field: 'name', value: 'N'.repeat(201) },
  { field: 'email', value: `${'e'.repeat(320)}@buyer.example.test` },
  { field: 'phone', value: '1'.repeat(51) },
  { field: 'company', value: 'C'.repeat(301) },
  { field: 'country', value: 'X'.repeat(101) },
  { field: 'quantity', value: '9'.repeat(400) },
  { field: 'subject', value: 'S'.repeat(501) },
  { field: 'message', value: 'M'.repeat(10_001) },
  { field: 'address', value: 'A'.repeat(513) },
  { field: 'address', value: '   ' },
  { field: 'slot', value: 'T'.repeat(201), named: /slot|call.?time/i },
  { field: 'slot', value: ' ', named: /slot|call.?time/i },
]
const JSON_CASES: readonly Case[] = [
  ...FORM_CASES.map((c) => (c.field === 'extraFields' ? { field: c.field, value: { incoterm: 'CIF' } } : c)),
  { field: 'deliveryDock', value: 'Dock 9' },
  { field: 'buyerName', value: 'N'.repeat(201), named: /name/i },
  { field: 'buyerEmail', value: `${'e'.repeat(320)}@buyer.example.test`, named: /email/i },
  { field: 'buyerPhone', value: '1'.repeat(51), named: /phone/i },
  { field: 'companyName', value: 'C'.repeat(301), named: /company/i },
  { field: 'buyerCountry', value: 'X'.repeat(101), named: /country/i },
  { field: 'shippingAddress', value: 'A'.repeat(513) },
  { field: 'shippingAddress', value: 12, named: /shippingAddress/i },
  { field: 'preferredCallTime', value: 'T'.repeat(201) },
]
const TRANSPORTS = [
  { how: 'form', cases: FORM_CASES },
  { how: 'json', cases: JSON_CASES },
] as const

const good = (email: string, idempotencyKey: string): Record<string, unknown> => ({
  idempotencyKey,
  name: 'Clara Meyer',
  email,
  message: 'Please quote.',
  'cf-turnstile-response': 'test-turnstile-pass',
})
/** The good fields with one of them replaced or added; the long name of a field takes the place of the short one. */
function withCase(base: Record<string, unknown>, c: Case): Record<string, unknown> {
  const body = { ...base }
  if (c.field === 'buyerName') delete body.name
  if (c.field === 'buyerEmail') delete body.email
  return { ...body, [c.field]: c.value }
}
const send = (env: Env, how: 'form' | 'json', body: Record<string, unknown>, ip?: string) =>
  how === 'json'
    ? env.post(JSON.stringify({ ...body, consent: true }), JSON_TYPE, ip)
    : env.post(new URLSearchParams({ ...(body as Record<string, string>), consent: 'on' }).toString(), URLENCODED, ip)

describe('a field the site does not know, or a value that is too long', () => {
  for (const { how, cases } of TRANSPORTS) {
    for (const mode of ['database', 'memory'] as const) {
      it(`${how} post, ${mode}: is refused with 400 that names the field; no row, no receipt, no human check used`, async () => {
        const env = await start(mode)
        const before = (await rows()).length
        const wrong: string[] = []
        for (const [index, c] of cases.entries()) {
          const what = `${c.field}=${JSON.stringify(c.value).slice(0, 20)}`
          const res = await send(env, how, withCase(good(`bad-${index}@buyer.example.test`, `2296-bad-${how}-${mode}-${100 + index}`), c))
          const text = await res.text()
          if (res.status !== 400) wrong.push(`${what}: ${res.status} ${text.slice(0, 120)}`)
          // "message" is also the key of the error text itself
          else if (!named(c).test(text.replace('"message":', ''))) wrong.push(`${what}: 400 does not name the field: ${text.slice(0, 120)}`)
          if (/receiptRef|INQ-|accepted|inquiryId/.test(text)) wrong.push(`${what}: looks like a receipt: ${text.slice(0, 120)}`)
        }
        expect(wrong).toEqual([])
        expect(env.verifyToken).not.toHaveBeenCalled()
        expect((await rows()).length).toBe(before)
        expect(env.runtime.crmInquiries.findOverdueUnrespondedInquiries(SELLER.tenantId, 0)).toHaveLength(0)
      })
    }

    it(`${how} post: refusals do not use up the buyer's five submissions`, async () => {
      const env = await start()
      const ip = nextIp()
      for (const [index, c] of cases.entries())
        await send(env, how, withCase(good(`limit-${index}@buyer.example.test`, `2296-limit-${how}-${100 + index}`), c), ip)
      const statuses: number[] = []
      for (let i = 0; i < 6; i += 1) statuses.push((await send(env, how, good(`ok-${how}-${i}@buyer.example.test`, `2296-ok-${how}-000000${i}`), ip)).status)
      // the sixth shows that the limit itself is on
      expect(statuses).toEqual([202, 202, 202, 202, 202, 429])
    })

    it(`${how} post: an unknown field is refused without reading other published pages`, async () => {
      const env = await start()
      env.readFile.mockClear()
      const res = await send(env, how, { ...good('reads@buyer.example.test', `2296-reads-${how}-0001`), voltage: '230V' })
      expect(res.status).toBe(400)
      expect(env.readFile.mock.calls.map(([call]) => call.path).filter((path) => !/^releases\/[^/]+\/[^/]+\/index\.html$/.test(path))).toEqual([])
    })
  }

  it('the longest values that fit are stored whole', async () => {
    const env = await start()
    for (const how of ['form', 'json'] as const) {
      const email = `max-${how}@buyer.example.test`
      const body = {
        ...good(email, `2296-max-${how}-0000001`),
        address: `A${'b'.repeat(510)}C`,
        slot: `T${'u'.repeat(198)}V`,
        phone: '1'.repeat(50),
        company: 'C'.repeat(300),
        message: 'M'.repeat(10_000),
      }
      const res = await send(env, how, body)
      expect(res.status, how).toBe(202)
      expect((await rows('buyer_email = $1', [email]))[0], how).toMatchObject({
        shipping_address: body.address,
        preferred_call_time: body.slot,
        buyer_phone: body.phone,
        buyer_company: body.company,
        message: body.message,
      })
    }
  })

  it('technical fields the site sends itself are not refused and never decide where the inquiry goes', async () => {
    const env = await start()
    const extra = {
      tenantId: OTHER.tenantId,
      siteId: OTHER.siteId,
      targetUrl: 'https://evil.example/',
      landingPath: '/contact',
      locale: 'en',
      utmSource: 'google',
    }
    for (const how of ['form', 'json'] as const) {
      const res = await send(env, how, { ...good(`tech-${how}@buyer.example.test`, `2296-tech-${how}-000001`), ...extra })
      expect(res.status, how).toBe(202)
      expect(await rows('buyer_email = $1', [`tech-${how}@buyer.example.test`]), how).toMatchObject([{ tenant_id: SELLER.tenantId, message: 'Please quote.' }])
    }
    expect(await rows('tenant_id = $1', [OTHER.tenantId])).toHaveLength(0)
  })

  it('a country that names none is the only thing the server writes under the message', async () => {
    const env = await start()
    for (const how of ['form', 'json'] as const) {
      const email = `land-${how}@buyer.example.test`
      const res = await send(env, how, { ...good(email, `2296-land-${how}-000001`), country: 'Somewhere north', address: ADDRESS, slot: SLOT })
      expect(res.status, how).toBe(202)
      expect((await rows('buyer_email = $1', [email]))[0], how).toMatchObject({
        shipping_address: ADDRESS,
        preferred_call_time: SLOT,
        message: 'Please quote.\n\nCountry (as typed): Somewhere north',
      })
    }
  })
})

describe('the in-memory path', () => {
  it.each(['form', 'json'] as const)('%s post: address and call time are fields of the record, the message is the buyer’s', async (how) => {
    const env = await start('memory')
    const res = await send(env, how, { ...good('memory@buyer.example.test', `2296-memory-${how}-01`), address: ADDRESS, slot: SLOT, message: MESSAGE })
    expect(res.status).toBe(201)
    const stored = env.runtime.crmInquiries.findOverdueUnrespondedInquiries(SELLER.tenantId, 0)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ shippingAddress: ADDRESS, preferredCallTime: SLOT, message: MESSAGE })
  })
})
