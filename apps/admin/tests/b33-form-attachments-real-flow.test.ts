// The product and contact forms with a drawing: the published page's own script, the storefront worker, real migrations
// (PGlite) and the admin's reader. The second tenant is the negative control.
import { createRequire } from 'node:module'
import { createServer, type Server } from 'node:net'
import { runInNewContext } from 'node:vm'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDefaultInquiryDesignerFields, setInquiryFieldVisibility } from '@/app/editor/form-designer/form-designer-model'
import { readMerchantInquiryAttachment } from '@/server/inquiry-attachments'
import { savedInquiryForm, withoutHiddenFields } from '@/server/inquiry-form-compile'
import { saveInquiryDesigner, saveInquiryDesignerSchema } from '@/server/inquiry-form-designer'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const vitestRequire = createRequire(import.meta.resolve('vitest'))
// biome-ignore lint/suspicious/noExplicitAny: happy-dom is only reachable through vitest and has no types here
const { Window } = vitestRequire('happy-dom') as { Window: new (opts?: Record<string, unknown>) => any }

const uid = (n: number) => `b3300000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), viewerId: uid(41), releaseId: 'rel-b33-a-1', slug: 'b33-seller-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), viewerId: uid(42), releaseId: 'rel-b33-b-1', slug: 'b33-seller-b' }
const SELLERS = [SELLER_A, SELLER_B]
const PDF = Buffer.from('%PDF-1.4\nsynthetic drawing\n%%EOF\n')

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let clamd: Server
const lockedFiles = false
let ip = 0
let env: { worker: ReturnType<typeof createStorefrontWorker> }
const urls = new Map<string, string>()

async function sql<T>(text: string, params: unknown[] = []) {
  return (
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<T>(text, params)
    })
  ).rows
}

beforeAll(async () => {
  // A local stand-in for clamd: "EICAR" in the stream is reported as found, everything else as clean.
  clamd = createServer((socket) => {
    let seen = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      seen = Buffer.concat([seen, chunk])
      if (seen.subarray(-4).equals(Buffer.alloc(4)))
        socket.end(lockedFiles ? 'stream: Heuristics.Encrypted.PDF FOUND\0' : seen.includes('EICAR') ? 'stream: Eicar FOUND\0' : 'stream: OK\0')
    })
  })
  await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('CLAMD_ADDRESS', `127.0.0.1:${(clamd.address() as { port: number }).port}`)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)

  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(adminDb)
  for (const seller of SELLERS) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Synthetic Seller Ltd', 'Synthetic', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [seller.tenantId, seller.slug],
    )
    for (const [id, role] of [
      [seller.userId, 'OWNER'],
      [seller.viewerId, 'VIEWER'],
    ]) {
      await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Synthetic')`, [id, `${role}@${seller.slug}.example.invalid`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [seller.tenantId, id, role])
    }
    await sql(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [seller.siteId, seller.tenantId])
  }

  // the merchant chose "Files (drawings, photos)" on the forms
  const demoWithFiles = () => {
    const demo = buildDemoCompileInput()
    const pages = JSON.parse(JSON.stringify(demo.site.pages).replaceAll('"extraFields":[', '"extraFields":["attachment",')) as typeof demo.site.pages
    return { ...demo, site: { ...demo.site, pages } }
  }
  const runtime = createPlatformBackendRuntime()
  const sites = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    // the second site carries the human check widget, so both versions of the page script run
    const artifact = createStaticSiteRenderer().compileStaticSiteRelease({
      ...demoWithFiles(),
      ...(seller === SELLER_B ? { turnstileSiteKey: '1x00000000000000000000AA' } : {}),
      tenantId: seller.tenantId,
      releaseId: seller.releaseId,
      baseUrl: `https://${host}`,
    })
    await runtime.siteEngine.publishStaticRelease({
      tenantId: seller.tenantId,
      releaseId: seller.releaseId,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: artifact.files,
    })
    sites.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.set(seller.tenantId, `https://${host}`)
  }
  env = { worker: createStorefrontWorker({ runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } }) }
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  clamd?.close()
  await fx?.close()
}, 60_000)

/** Opens the published contact page, picks the files, fills the form and lets the page's own script send it. */
async function open(seller: typeof SELLER_A, files: { name: string; bytes: Buffer }[], fields: Record<string, string> = {}, token = 'test-turnstile-pass') {
  const base = urls.get(seller.tenantId) as string
  const page = await env.worker.fetch(new Request(`${base}/contact`))
  expect(page.status).toBe(200)
  const html = await page.text()
  const win = new Window({
    url: `${base}/contact`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')
  const form = doc.querySelector('form[data-inquiry-form]')
  const input = form.querySelector('input[type="file"]')
  const picked = files.map((f) => new File([new Uint8Array(f.bytes)], f.name))
  Object.defineProperty(input, 'files', { configurable: true, value: picked })
  const hidden = (name: string, value: string) => {
    const field = doc.createElement('input')
    field.type = 'hidden'
    field.name = name
    field.value = value
    form.appendChild(field)
  }
  if (token) hidden('cf-turnstile-response', token)
  for (const [name, value] of Object.entries(fields)) hidden(name, value)
  const src = /<script\b[^>]*\ssrc="(\/assets\/site\.[0-9a-f]+\.js)"/.exec(html)?.[1]
  const script = await (await env.worker.fetch(new Request(`${base}${src}`))).text()
  const answers: { status: number; type: string; body: { receiptRef?: string; code?: string } }[] = []
  // happy-dom's FormData does not read the files set above, so the browser's is rebuilt from the form's fields
  class PageFormData extends FormData {
    constructor(source?: typeof form) {
      super()
      if (!source) return
      for (const el of source.querySelectorAll('input, textarea, select')) {
        if (!el.name) continue
        if (el.type === 'file') for (const file of picked.length ? picked : [new File([], '')]) this.append(el.name, file)
        else if (el.type !== 'checkbox' || el.checked) this.append(el.name, el.value)
      }
    }
  }
  const globals = {
    document: doc,
    location: { pathname: '/contact', search: '', origin: base, hash: '' },
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    fetch: async (url: string, init: { method: string; headers: Record<string, string>; body: FormData }) => {
      const headers = new Headers(init.headers)
      headers.set('origin', base)
      headers.set('sec-fetch-site', 'same-origin')
      headers.set('cf-connecting-ip', `203.0.113.${++ip}`)
      const request = new Request(new URL(url, base), { method: init.method, headers, body: init.body })
      const type = request.headers.get('content-type')?.split(';')[0] ?? ''
      const res = await env.worker.fetch(request)
      answers.push({ status: res.status, type, body: (await res.clone().json()) as { receiptRef?: string; code?: string } })
      return res
    },
    FormData: PageFormData,
    URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })
  const field = (name: string) => form.querySelector(`[name="${name}"]`)
  const status = form.querySelector('.form-status')
  return {
    doc,
    form,
    input,
    field,
    status,
    answers,
    async submit(email: string, consent = true) {
      field('name').value = 'Clara Hoffmann'
      field('email').value = email
      field('message').value = 'Drawing attached.'
      field('consent').checked = consent
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
      if (consent) await vi.waitFor(() => expect(answers.length).toBe(1), { timeout: 10_000 })
      await new Promise((done) => setTimeout(done, 30))
    },
  }
}

const inquiriesOf = (email: string) =>
  sql<{ id: string; tenant_id: string; receipt_ref: string | null }>('SELECT id, tenant_id, receipt_ref FROM inquiry WHERE buyer_email = $1', [email])

describe('b33 drawings from the contact form', () => {
  it.each([
    ['without the widget', SELLER_A, SELLER_B],
    ['with the widget', SELLER_B, SELLER_A],
  ])('%s: the file arrives, only its seller reads it, and the confirmation replaces the form', async (_name, seller, stranger) => {
    const email = `${seller.slug}@buyer.example.test`
    const page = await open(seller, [{ name: 'bay layout.pdf', bytes: PDF }])
    await page.submit(email)
    expect(page.answers).toMatchObject([{ status: 202, type: 'multipart/form-data' }])
    const ref = page.answers[0]?.body.receiptRef as string
    const [row] = await inquiriesOf(email)
    expect(row).toMatchObject({ tenant_id: seller.tenantId, receipt_ref: ref })

    const done = page.doc.querySelector('[data-inquiry-done]')
    expect(done.textContent).toContain(ref)
    expect(done.getAttribute('tabindex')).toBe('-1')
    expect(page.form.hidden).toBe(true)

    const session = { tenantId: seller.tenantId, userId: seller.userId }
    const attachment = (await readMerchantInquiryDetail(adminDb, session, row?.id as string)).thread?.[0]?.attachments?.[0]
    expect((await readMerchantInquiryAttachment(adminDb, session, row?.id as string, attachment?.id as string)).content.equals(PDF)).toBe(true)
    await expect(
      readMerchantInquiryAttachment(adminDb, { tenantId: stranger.tenantId, userId: stranger.userId }, row?.id as string, attachment?.id as string),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('sends the plain form when no file is chosen', async () => {
    const page = await open(SELLER_A, [])
    await page.submit('nofile@buyer.example.test')
    expect(page.answers).toMatchObject([{ status: 202 }])
    expect(await inquiriesOf('nofile@buyer.example.test')).toHaveLength(1)
    expect(page.form.hidden).toBe(true)
  })

  it.each([
    ['a type that is not accepted', 'tool.exe', Buffer.from('MZ synthetic'), {}, 'test-turnstile-pass', true, 415],
    ['a file over 5 MB', 'big.pdf', Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), {}, 'test-turnstile-pass', true, 413],
    ['an infected file', 'virus.pdf', Buffer.from('%PDF-1.4 EICAR'), {}, 'test-turnstile-pass', true, 422],
    ['no human check token', 'a.pdf', PDF, {}, '', true, 403],
    ['the honeypot filled', 'a.pdf', PDF, { honeypot: 'bot' }, 'test-turnstile-pass', true, 202],
  ] as const)('stores nothing for %s and keeps what was typed and chosen', async (name, file, bytes, fields, token, consent, status) => {
    const email = `${name.replaceAll(' ', '-')}@buyer.example.test`
    // the widget's script stops an empty token itself, so that case runs on the page without it
    const page = await open(SELLER_A, [{ name: file, bytes }], fields, token)
    await page.submit(email, consent)
    expect(page.answers[0]?.status).toBe(status)
    expect(await inquiriesOf(email)).toHaveLength(0)
    expect(page.form.hidden).toBe(false)
    expect(page.doc.querySelector('[data-inquiry-done]')).toBeNull()
    expect(page.field('message').value).toBe('Drawing attached.')
    expect(page.input.files[0].name).toBe(file)
    if (status === 415) expect(page.status.textContent).toBe(page.input.getAttribute('data-msg-attachment_type'))
    if (status === 413) expect(page.status.textContent).toBe(page.input.getAttribute('data-msg-attachment_too_large'))
  })

  it('does not send without consent, and the worker refuses files sent without it', async () => {
    const page = await open(SELLER_A, [{ name: 'a.pdf', bytes: PDF }])
    await page.submit('no-consent@buyer.example.test', false)
    expect(page.answers).toHaveLength(0)
    const base = urls.get(SELLER_A.tenantId) as string
    const body = new FormData()
    const fields = {
      name: 'B',
      email: 'no-consent@buyer.example.test',
      message: 'M',
      idempotencyKey: 'b33-no-consent-000001',
      'cf-turnstile-response': 'test-turnstile-pass',
    }
    body.append('payload', JSON.stringify(fields))
    body.append('attachments', new File([new Uint8Array(PDF)], 'a.pdf'))
    const headers = { origin: base, 'sec-fetch-site': 'same-origin', 'x-inquiry-attachments': '1' }
    const res = await env.worker.fetch(new Request(`${base}/_api/inquiry`, { method: 'POST', headers, body }))
    expect(await res.json()).toMatchObject({ message: expect.stringMatching(/consent/i) })
    expect(await inquiriesOf('no-consent@buyer.example.test')).toHaveLength(0)
  })

  it('still takes what already published pages send: JSON, and a form without the file header', async () => {
    const base = urls.get(SELLER_A.tenantId) as string
    const fields = { name: 'Old Page', message: 'Please quote.', 'cf-turnstile-response': 'test-turnstile-pass' }
    const headers = { origin: base, 'sec-fetch-site': 'same-origin' }
    const json = await env.worker.fetch(
      new Request(`${base}/_api/inquiry`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, email: 'old-json@buyer.example.test', consent: true, idempotencyKey: 'b33-old-json-000001' }),
      }),
    )
    const body = new FormData()
    for (const [k, v] of Object.entries({ ...fields, email: 'old-form@buyer.example.test', consent: 'on' })) body.append(k, v)
    const form = await env.worker.fetch(new Request(`${base}/_api/inquiry`, { method: 'POST', headers, body }))
    expect([json.status, form.status]).toEqual([202, 202])
    expect(await inquiriesOf('old-json@buyer.example.test')).toHaveLength(1)
    expect(await inquiriesOf('old-form@buyer.example.test')).toHaveLength(1)
  })

  it('the form designer offers files as an optional choice that is off until chosen', async () => {
    const session = { tenantId: SELLER_A.tenantId, userId: SELLER_A.userId }
    const base = createDefaultInquiryDesignerFields()
    expect(base.find((f) => f.key === 'attachment')?.visibility).toBe('hidden')
    expect(setInquiryFieldVisibility(base, 'attachment', 'required').fields.find((f) => f.key === 'attachment')?.visibility).toBe('optional')
    const payload = (visibility: 'optional' | 'hidden' | 'required') => ({
      fields: base.map((f) => ({ key: f.key, visibility: f.key === 'attachment' ? visibility : f.visibility, labels: { ...f.labels } })),
    })
    expect(saveInquiryDesignerSchema.safeParse(payload('required')).success).toBe(false)
    const settings = async () =>
      (await sql<{ settings: Record<string, unknown> | null }>(`SELECT settings FROM site WHERE id = $1`, [SELLER_A.siteId]))[0]?.settings
    const block = (id: string) => ({ type: 'InquiryForm', props: { id, extraFields: ['company', 'attachment'] } })

    await saveInquiryDesigner(adminDb, session, SELLER_A.siteId, saveInquiryDesignerSchema.parse(payload('optional')))
    let saved = await settings()
    expect(savedInquiryForm(saved)?.fields.find((f) => f.key === 'attachment')).toMatchObject({ required: false, labelEn: 'Files (drawings, photos)' })
    expect(withoutHiddenFields(block('own'), saved).props.extraFields).toEqual(['company', 'attachment'])

    // hidden again: gone from the forms the merchant composes, kept on the product page's generated one
    const { updatedAt } = await saveInquiryDesigner(adminDb, session, SELLER_A.siteId, saveInquiryDesignerSchema.parse(payload('hidden')))
    expect(updatedAt).toBeTruthy()
    saved = await settings()
    expect(savedInquiryForm(saved)?.fields.some((f) => f.key === 'attachment')).toBe(false)
    expect(withoutHiddenFields(block('own'), saved).props.extraFields).toEqual(['company'])
    expect(withoutHiddenFields(block('product-inquiry'), saved).props.extraFields).toEqual(['company', 'attachment'])
  })
})
