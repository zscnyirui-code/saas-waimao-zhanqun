// #2296, review round 1 (G1, G4, G5, G7): every form a builder of this repository puts on a page can be sent as it stands, with and without
// its optional fields and without the page script; the product a template asks for is kept with the inquiry; the human check's own fields
// are no reason to refuse; a line break counts as one character. Real migrations (PGlite), real renderer output, real worker.

import { createRequire } from 'node:module'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildT01LightingCompileInput } from '@platform/renderer/builtin-template-t01'
import { buildT02ApplianceCompileInput } from '@platform/renderer/builtin-template-t02'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  readonly tagName: string
  getAttribute(name: string): string | null
  querySelectorAll(sel: string): Iterable<DomEl>
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (opts?: Record<string, unknown>) => { DOMParser: new () => { parseFromString(html: string, type: string): DomEl } }
}
const parser = new new Window({
  settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
}).DOMParser()

const uid = (n: number) => `d2960000-4444-4000-8000-${String(n).padStart(12, '0')}`
const OTHER_TENANT = uid(99)
const INQUIRY_FORM = 'form[action="/_api/inquiry"]:not([data-chat-lead-form])'
const MESSAGE = 'Need photometric files for 250 fixtures.\n\nPlease answer by e-mail.'
const TOKEN = 'test-turnstile-pass'
const LONG_PROOF = 'P'.repeat(2_000)

type Fields = Record<string, string>
type Mode = 'database' | 'memory'
type Transport = 'plain' | 'multipart' | 'payload' | 'json'
const TRANSPORTS: readonly Transport[] = ['plain', 'multipart', 'payload', 'json']

const oem = (industry: 'lighting' | 'small_appliance'): CompileInput => ({
  ...buildDemoCompileInput(),
  buyerPages: {
    brandName: 'Synthetic Seller',
    legalEntityName: 'Synthetic Seller Ltd.',
    oemOdm: { industry, processSteps: [{ stepNumber: 1, title: 'Brief', details: 'Share your drawing' }] },
  },
})
/** Each site is a seller of its own. */
const SITES = [
  { name: 'template T01', slug: 'g-2296-t01', build: () => buildT01LightingCompileInput() },
  { name: 'template T02', slug: 'g-2296-t02', build: () => buildT02ApplianceCompileInput() },
  { name: 'the demo site with a lighting OEM page', slug: 'g-2296-oem-l', build: () => oem('lighting') },
  { name: 'the demo site with an appliance OEM page', slug: 'g-2296-oem-a', build: () => oem('small_appliance') },
].map((site, i) => ({ ...site, tenantId: uid(i + 1), siteId: uid(i + 11), releaseId: `rel-2296-g${i}` }))
type Site = (typeof SITES)[number]
const [T01, T02, OEM_LIGHTING, OEM_APPLIANCES] = SITES as [Site, Site, Site, Site]

type Files = ReturnType<ReturnType<typeof createStaticSiteRenderer>['compileStaticSiteRelease']>['files']
const published = new Map<string, Files>()
let fx: TestDb
let edgeDb: Db
let counter = 0

beforeAll(async () => {
  for (const site of SITES)
    published.set(
      site.slug,
      createStaticSiteRenderer().compileStaticSiteRelease({
        ...site.build(),
        tenantId: site.tenantId,
        releaseId: site.releaseId,
        baseUrl: `https://${site.slug}.sites.neutral-host.test`,
      }).files,
    )
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const { tenantId, slug, siteId } of [...SITES, { tenantId: OTHER_TENANT, slug: 'g-2296-other', siteId: uid(98) }]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [siteId, tenantId])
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

type Row = Record<string, unknown> & { tenant_id: string; message: string; shipping_address: string | null; preferred_call_time: string | null }
const rows = (where: string, params: unknown[]) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<Row>(`SELECT * FROM inquiry WHERE ${where} ORDER BY received_at, id`, params)
    return res.rows.map((row): Row => ({ ...row, message: row.message.replaceAll('\r\n', '\n') }))
  })

async function start(site: Site, mode: Mode = 'database') {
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
  const host = runtime.siteEngine.allocatePlatformSubdomain(site.tenantId, site.slug)
  const { tenantId, siteId, releaseId } = site
  await runtime.siteEngine.publishStaticRelease({ tenantId, releaseId, trustLevel: 'T2', servingState: 'NORMAL', files: published.get(site.slug) ?? {} })
  const target = { tenantId, siteId, releaseId, canonicalSiteUrl: `https://${host}/` }
  const worker = createStorefrontWorker(
    mode === 'memory' ? { runtime } : { runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => (hostname === host ? target : null) } },
  )
  const baseUrl = `https://${host}`
  /** Sends the fields the way a browser or a page script does; a form post carries a line break as CR LF. */
  const send = (transport: Transport, fields: Fields, path = '/contact') => {
    counter += 1
    const key = fields.idempotencyKey ?? `2296-g-${String(counter).padStart(12, '0')}`
    const headers: Record<string, string> = {
      origin: baseUrl,
      referer: `${baseUrl}${path}`,
      'cf-connecting-ip': `10.97.${Math.floor(counter / 250)}.${(counter % 250) + 1}`,
      'x-inquiry-receipt-mode': 'durable-ref',
    }
    const crlf = Object.entries(fields).map(([name, value]) => [name, value.replace(/\r?\n/g, '\r\n')] as const)
    const { attachments: _a, website: _w, consent: _c, ...rest } = fields
    const typed = { ...rest, consent: true, idempotencyKey: key, ...(rest.quantity ? { requestedQuantity: Number(rest.quantity) } : {}) }
    let body: string | FormData
    if (transport === 'plain') {
      headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
      body = new URLSearchParams(crlf.map(([name, value]): [string, string] => [name, value])).toString()
    } else if (transport === 'json') {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(typed)
    } else {
      body = new FormData()
      if (transport === 'payload') {
        headers['x-inquiry-attachments'] = '1'
        body.append('payload', JSON.stringify(typed))
      } else for (const [name, value] of [...crlf, ['idempotencyKey', key] as const]) if (name !== 'attachments') body.append(name, value)
    }
    return worker.fetch(new Request(`${baseUrl}/_api/inquiry`, { method: 'POST', headers, body }))
  }
  return { runtime, send }
}

/** What a buyer types. The two product fields are the ones of the templates. */
const TYPED: Readonly<Fields> = {
  name: 'Clara Meyer',
  phone: '+49 30 5550101',
  company: 'Lichtwerk GmbH',
  country: 'Germany',
  quantity: '250',
  subject: 'Sample request',
  address: 'Industriestr. 14, 80331 Munich',
  slot: '15:00 UTC',
  message: MESSAGE,
  model: 'ZX-Model-7781',
  productSku: 'ZX-Sku-4409',
}
const COLUMNS: Readonly<Fields> = {
  buyer_name: 'name',
  buyer_email: 'email',
  buyer_phone: 'phone',
  buyer_company: 'company',
  subject: 'subject',
  shipping_address: 'address',
  preferred_call_time: 'slot',
}

interface PublishedForm {
  readonly path: string
  readonly names: readonly string[]
  /** the answers an OEM page asks for: [name of the control or null, its label] */
  readonly specs: readonly (readonly [string | null, string])[]
}
/** The inquiry forms on the published pages, each set of fields once. */
function formsOf(site: Site): PublishedForm[] {
  const seen = new Map<string, PublishedForm>()
  for (const [file, { content }] of Object.entries(published.get(site.slug) ?? {})) {
    if (!file.endsWith('.html')) continue
    for (const form of parser.parseFromString(content, 'text/html').querySelectorAll(INQUIRY_FORM)) {
      const controls = [...form.querySelectorAll('input, textarea, select')]
      const specs = controls
        .filter((el) => el.getAttribute('data-spec') !== null)
        .map((el) => [el.getAttribute('name'), el.getAttribute('data-spec') ?? ''] as const)
      const names = [...new Set(controls.map((el) => el.getAttribute('name')).filter((name) => name !== null))]
      const key = names.join()
      if (!seen.has(key)) seen.set(key, { path: `/${file.replace(/index\.html$/, '')}`, names, specs })
    }
  }
  return [...seen.values()]
}

/** The form as a browser posts it: every control of it, the optional ones filled or empty. */
function filled(form: PublishedForm, email: string, optional: 'filled' | 'empty'): Fields {
  const specs = new Set(form.specs.map(([name]) => name))
  const sent: Fields = { 'cf-turnstile-response': TOKEN }
  for (const name of form.names) {
    if (name === 'consent') sent[name] = 'on'
    else if (name === 'email') sent[name] = email
    else if (name === 'website' || name === 'attachments') sent[name] = ''
    else if (specs.has(name)) sent[name] = optional === 'filled' ? `spec-${name}-5520` : ''
    else if (TYPED[name] === undefined) throw new Error(`${form.path} has a field "${name}" nobody decided where to keep`)
    else sent[name] = optional === 'filled' || name === 'name' || name === 'message' ? TYPED[name] : ''
  }
  return sent
}

/** Everything the inquiry holds apart from the two columns that are never a place for something else. */
const kept = ({ shipping_address: _s, preferred_call_time: _p, ...row }: Row) => JSON.stringify(row)

describe('G1: every form of a built-in site', () => {
  it('template T01 asks for a model, template T02 for a SKU and a model', () => {
    const asked = (site: Site) => new Set(formsOf(site).flatMap((form) => form.names))
    expect([...asked(T01)]).toContain('model')
    expect([...asked(T02)]).toEqual(expect.arrayContaining(['productSku', 'model']))
  })

  for (const site of [T01, T02])
    for (const optional of ['empty', 'filled'] as const)
      it.each(TRANSPORTS)(`${site.name}, optional fields ${optional}: is taken and kept whole, sent as %s`, async (transport) => {
        const { send } = await start(site)
        const forms = formsOf(site)
        expect(forms.length).toBeGreaterThanOrEqual(3)
        for (const [index, form] of forms.entries()) {
          const sent = filled(form, `${site.slug}-${optional}-${transport}-${index}@buyer.example.test`, optional)
          const res = await send(transport, sent, form.path)
          expect(`${form.path}: ${res.status} ${await res.text()}`).toMatch(/: 202 \{"accepted":true,"receiptRef":"INQ-[0-9A-F]{16}"\}$/)
          const stored = await rows('buyer_email = $1', [sent.email])
          expect(stored, form.path).toHaveLength(1)
          const row = stored[0] as Row
          expect(row).toMatchObject({ tenant_id: site.tenantId, site_id: site.siteId })
          for (const [column, name] of Object.entries(COLUMNS)) expect(row[column], `${form.path} ${column}`).toBe(sent[name] || null)
          const product = ['productSku', 'model'].filter((name) => sent[name])
          for (const name of product) expect(kept(row), `${form.path} ${name}`).toContain(sent[name])
          // the buyer's words come first and unchanged; an empty field leaves no line behind
          if (product.length > 0) expect(row.message.startsWith(MESSAGE), form.path).toBe(true)
          else expect(row.message).toBe(MESSAGE)
        }
      })

  it('a repeated post keeps the product once, and only with this seller', async () => {
    const { send } = await start(T02)
    const fields = {
      name: 'Clara',
      email: 'product-replay@buyer.example.test',
      message: MESSAGE,
      productSku: TYPED.productSku as string,
      model: TYPED.model as string,
      consent: 'on',
      tenantId: OTHER_TENANT,
      idempotencyKey: '2296-product-replay-01',
      'cf-turnstile-response': TOKEN,
    }
    const answers = [await send('plain', fields), await send('plain', fields), await send('plain', { ...fields, model: 'ZX-Other-1' })]
    expect(answers.map((res) => res.status)).toEqual([202, 202, 202])
    const stored = await rows('buyer_email = $1', [fields.email])
    expect(stored).toHaveLength(1)
    expect(stored[0]?.tenant_id).toBe(T02.tenantId)
    expect(kept(stored[0] as Row).split(fields.model)).toHaveLength(2)
    expect(kept(stored[0] as Row)).not.toContain('ZX-Other-1')
    expect(await rows('tenant_id = $1', [OTHER_TENANT])).toHaveLength(0)
  })

  it.each(['plain', 'json'] as const)('a product field that is too long is refused by name, sent as %s', async (transport) => {
    const { send } = await start(T02)
    for (const name of ['model', 'productSku']) {
      const email = `long-${name}-${transport}@buyer.example.test`
      const res = await send(transport, { name: 'Clara', email, message: MESSAGE, consent: 'on', [name]: 'M'.repeat(5_000), 'cf-turnstile-response': TOKEN })
      expect(res.status, name).toBe(400)
      const text = await res.text()
      expect(text).toMatch(new RegExp(`\\b${name}\\b`))
      // the field is known: what is wrong is its length
      expect(text).not.toContain('Unrecognized')
      expect(await rows('buyer_email = $1', [email])).toHaveLength(0)
    }
  })
})

describe('G4: the OEM page without the page script', () => {
  it.each([
    ['lighting', OEM_LIGHTING],
    ['appliances', OEM_APPLIANCES],
  ])('%s: the form is taken as it stands, and an answer it posts is kept', async (name, site) => {
    const form = formsOf(site).find(({ specs }) => specs.length > 0)
    if (!form) throw new Error('No OEM form with questions of its own')
    expect(form.specs).toHaveLength(3)
    const { send } = await start(site)
    for (const optional of ['filled', 'empty'] as const) {
      const sent = filled(form, `oem-${name}-${optional}@buyer.example.test`, optional)
      const res = await send('plain', sent, form.path)
      expect(`${optional}: ${res.status} ${await res.text()}`).toMatch(/: 202 /)
      const stored = await rows('buyer_email = $1', [sent.email])
      expect(stored).toHaveLength(1)
      const row = stored[0] as Row
      expect(row.message.startsWith(MESSAGE)).toBe(true)
      for (const [spec] of form.specs) if (spec && sent[spec]) expect(kept(row), spec).toContain(sent[spec])
    }
  })
})

describe('G5: the fields the human check adds to a form', () => {
  const base = (email: string): Fields => ({ name: 'Clara', email, message: MESSAGE, consent: 'on' })
  for (const mode of ['database', 'memory'] as const)
    it.each(TRANSPORTS)(`g-recaptcha-response next to cf-turnstile-response is no reason to refuse (${mode}), sent as %s`, async (transport) => {
      const { runtime, send } = await start(T01, mode)
      // a real proof is far longer than the short texts of a form
      for (const [index, value] of [TOKEN, '', LONG_PROOF].entries()) {
        const email = `check-${mode}-${transport}-${index}@buyer.example.test`
        const res = await send(transport, { ...base(email), 'cf-turnstile-response': TOKEN, 'g-recaptcha-response': value })
        expect(`${res.status} ${await res.text()}`).toMatch(mode === 'memory' ? /^20[12] / : /^202 /)
        if (mode === 'memory') continue
        const stored = await rows('buyer_email = $1', [email])
        expect(stored).toHaveLength(1)
        expect(stored[0]?.message).toBe(MESSAGE)
        // the proof is used, not kept
        for (const proof of [TOKEN, LONG_PROOF]) expect(JSON.stringify(stored[0])).not.toContain(proof)
      }
      if (mode === 'memory') expect(runtime.crmInquiries.findOverdueUnrespondedInquiries(T01.tenantId, 0)).toHaveLength(3)
    })

  it('the compatibility field never makes up for a check that failed', async () => {
    const { runtime, send } = await start(T01)
    vi.spyOn(runtime.adapters.turnstile, 'verifyToken').mockImplementation(async (...[input]) => ({
      verified: input.token === TOKEN,
      sandbox: true,
      challengeId: 'stub',
    }))
    const res = await send('plain', { ...base('no-check@buyer.example.test'), 'cf-turnstile-response': 'not-a-valid-proof', 'g-recaptcha-response': TOKEN })
    expect(res.status).toBe(403)
    expect(await rows('buyer_email = $1', ['no-check@buyer.example.test'])).toHaveLength(0)
  })
})

describe('G7: a line break of a form post counts as one character', () => {
  /** `length` characters as the buyer sees them, 300 of them line breaks. */
  const lines = (length: number, breaks = 300) => `${'ab\n'.repeat(breaks)}${'x'.repeat(length - 3 * breaks)}`
  const base = (email: string): Fields => ({ name: 'Clara', email, message: MESSAGE, consent: 'on', 'cf-turnstile-response': TOKEN })

  for (const mode of ['database', 'memory'] as const)
    it.each(['plain', 'multipart'] as const)(`a message and an address of the full length are taken (${mode}), sent as %s`, async (transport) => {
      const { runtime, send } = await start(T01, mode)
      const email = `breaks-${mode}-${transport}@buyer.example.test`
      const message = lines(10_000)
      const address = lines(512, 100)
      expect([message.length, address.length]).toEqual([10_000, 512])
      const res = await send(transport, { ...base(email), message, address })
      expect(`${res.status} ${await res.text()}`).toMatch(mode === 'memory' ? /^20[12] / : /^202 /)
      if (mode === 'database') expect(await rows('buyer_email = $1', [email])).toMatchObject([{ message, shipping_address: address }])
      else {
        const stored = runtime.crmInquiries.findOverdueUnrespondedInquiries(T01.tenantId, 0)
        expect(stored.map((one) => one.message.replaceAll('\r\n', '\n'))).toEqual([message])
        expect(stored[0]?.shippingAddress).toBe(address)
      }
    })

  it.each(['plain', 'multipart'] as const)('one character more is refused by name, sent as %s', async (transport) => {
    const { send } = await start(T01)
    for (const [name, value] of [
      ['message', lines(10_001)],
      ['address', lines(513, 100)],
    ] as const) {
      const email = `over-${name}-${transport}@buyer.example.test`
      const res = await send(transport, { ...base(email), [name]: value })
      expect(res.status, name).toBe(400)
      expect(((await res.json()) as { message: string }).message).toContain(name)
      expect(await rows('buyer_email = $1', [email])).toHaveLength(0)
    }
  })
})
