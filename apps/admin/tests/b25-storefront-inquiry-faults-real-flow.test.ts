// Batch 25: three faults of the published inquiry pages, on the real storefront worker, real migrations (PGlite) and the
// real admin readers. A: files picked on the basket page arrive on the inquiry. B: the typed country is stored.
// C: the reference the buyer sees is stored and is the number the export shows. The second tenant is the negative control.
import { createRequire } from 'node:module'
import { createServer, type Server } from 'node:net'
import { runInNewContext } from 'node:vm'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as getAttachment } from '@/app/api/merchant/inquiries/[inquiryId]/attachments/[attachmentId]/route'
import { GET as getGrowth } from '@/app/api/r3r4/growth/route'
import { readMerchantInquiryAttachment } from '@/server/inquiry-attachments'
import { readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { searchMerchantRecords } from '@/server/merchant-search'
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

const uid = (n: number) => `b2500000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), viewerId: uid(41), releaseId: 'rel-b25-a-1', slug: 'b25-seller-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), viewerId: uid(42), releaseId: 'rel-b25-b-1', slug: 'b25-seller-b' }
const SELLERS = [SELLER_A, SELLER_B]
const PDF = Buffer.from('%PDF-1.4\nsynthetic drawing\n%%EOF\n')

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let clamd: Server
let lockedFiles = false
let ip = 0
let env: { worker: ReturnType<typeof createStorefrontWorker>; urlA: string }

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

  const runtime = createPlatformBackendRuntime()
  const sites = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  let urlA = ''
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    const artifact = createStaticSiteRenderer().compileStaticSiteRelease({
      ...buildDemoCompileInput(),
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
    if (seller === SELLER_A) urlA = `https://${host}`
  }
  env = { worker: createStorefrontWorker({ runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } }), urlA }
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  clamd?.close()
  await fx?.close()
}, 60_000)

/** Opens the published basket page, picks the files, fills the form and lets the page's own script send it. */
async function sendBasket(email: string, files: { name: string; bytes: Buffer }[]) {
  const path = '/inquiry-basket'
  const page = await env.worker.fetch(new Request(`${env.urlA}${path}`))
  expect(page.status).toBe(200)
  const html = await page.text()
  const win = new Window({
    url: `${env.urlA}${path}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')
  const form = doc.querySelector('form[data-basket-form]')
  const input = doc.querySelector('#rfq-attachments')
  Object.defineProperty(input, 'files', { configurable: true, value: files.map((f) => new File([new Uint8Array(f.bytes)], f.name)) })
  const token = doc.createElement('input')
  token.type = 'hidden'
  token.name = 'cf-turnstile-response'
  token.value = 'test-turnstile-pass'
  form.appendChild(token)
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].flatMap(([, attrs, code]) =>
    /type=|\ssrc=/.test(attrs ?? '') ? [] : [code ?? ''],
  )
  let script = scripts.join('\n')
  if (!script.includes('data-quick-inquiry')) {
    const src = /<script\b[^>]*\ssrc="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
    script = await (await env.worker.fetch(new Request(`${env.urlA}${src}`))).text()
  }
  const answers: { status: number; body: { receiptRef?: string; code?: string } }[] = []
  const globals = {
    document: doc,
    location: { pathname: path, search: '', origin: env.urlA, hash: '' },
    addEventListener: () => {},
    fetch: async (url: string, init: { method: string; headers: Record<string, string>; body: unknown }) => {
      const headers = new Headers(init.headers)
      headers.set('origin', env.urlA)
      headers.set('sec-fetch-site', 'same-origin')
      headers.set('cf-connecting-ip', `203.0.113.${++ip}`)
      const res = await env.worker.fetch(new Request(new URL(url, env.urlA), { method: init.method, headers, body: init.body as string }))
      answers.push({ status: res.status, body: (await res.clone().json()) as { receiptRef?: string; code?: string } })
      return res
    },
    FormData,
    URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })
  form.querySelector('[name="name"]').value = 'Clara Hoffmann'
  form.querySelector('[name="email"]').value = email
  form.querySelector('[name="message"]').value = 'Drawing attached.'
  form.querySelector('[name="consent"]').checked = true
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
  const status = form.querySelector('[data-form-status]')
  // a refused file is named under the picker, every other outcome by the send button
  const fileError = doc.querySelector('[data-inquiry-files-error]')
  await vi.waitFor(() => expect(fileError.textContent ? 'error' : String(status.getAttribute('data-state'))).toMatch(/^(accepted|unconfirmed|error)$/), {
    timeout: 10_000,
  })
  return { answers, state: status.getAttribute('data-state') as string | null, text: status.textContent as string, fileError: fileError.textContent as string }
}

const inquiriesOf = (email: string) =>
  sql<{ id: string; tenant_id: string; buyer_country: string | null; receipt_ref: string | null; message: string }>(
    'SELECT id, tenant_id, buyer_country, receipt_ref, message FROM inquiry WHERE buyer_email = $1',
    [email],
  )

describe('A: files picked on the basket page arrive on the inquiry', () => {
  it('stores the file, lists it in the thread and lets only this seller download it', async () => {
    const sent = await sendBasket('files@buyer.example.test', [{ name: 'bay layout.pdf', bytes: PDF }])
    expect(sent.state).toBe('accepted')
    const [row] = await inquiriesOf('files@buyer.example.test')
    const session = { tenantId: SELLER_A.tenantId, userId: SELLER_A.userId }
    const detail = await readMerchantInquiryDetail(adminDb, session, row!.id)
    const attachment = detail.thread?.[0]?.attachments?.[0]
    expect(attachment?.fileName).toBe('bay layout.pdf')
    const file = await readMerchantInquiryAttachment(adminDb, session, row!.id, attachment!.id)
    expect(file.content.equals(PDF)).toBe(true)

    const other = { tenantId: SELLER_B.tenantId, userId: SELLER_B.userId }
    await expect(readMerchantInquiryAttachment(adminDb, other, row!.id, attachment!.id)).rejects.toMatchObject({ code: 'not_found' })
    const viewer = { tenantId: SELLER_A.tenantId, userId: SELLER_A.viewerId }
    await expect(readMerchantInquiryAttachment(adminDb, viewer, row!.id, attachment!.id)).rejects.toMatchObject({ code: 'forbidden' })

    // a file the scanner cannot look inside: the download says so, not that the scanner is down
    lockedFiles = true
    mocks.session.mockResolvedValue(session)
    const answer = await getAttachment(new Request('http://admin.test/'), { params: Promise.resolve({ inquiryId: row!.id, attachmentId: attachment!.id }) })
    lockedFiles = false
    expect(answer.status).toBe(422)
    expect(await answer.json()).toMatchObject({ reason: 'file_cannot_be_checked', message: expect.stringMatching(/password/) })
  })

  it.each([
    ['a type that is not accepted', 'tool.exe', Buffer.from('MZ synthetic'), 'attachment_type'],
    ['content that is not what the name says', 'drawing.pdf', Buffer.from('MZ synthetic'), 'attachment_type'],
    ['a file over 5 MB', 'big.pdf', Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), 'attachment_too_large'],
    ['an infected file', 'virus.pdf', Buffer.from('%PDF-1.4 EICAR'), 'attachment_infected'],
  ])('refuses %s, tells the buyer and stores nothing', async (_label, name, bytes, code) => {
    const email = `${code}-${name}@buyer.example.test`.replace(/\s/g, '')
    const sent = await sendBasket(email, [{ name, bytes }])
    // the page itself stops a file that is too large or has a wrong ending, before anything is sent
    expect(sent.answers[0]?.body.code).toBe(name === 'big.pdf' || name === 'tool.exe' ? undefined : code)
    expect(sent.state).not.toBe('accepted')
    expect(sent.fileError).toMatch(/file/i)
    expect(await inquiriesOf(email)).toHaveLength(0)
  })

  it.each([
    ['over 5 MB', 'big.pdf', Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), 413, 'attachment_too_large'],
    ['of a wrong type', 'tool.exe', Buffer.from('MZ synthetic'), 415, 'attachment_type'],
  ])('the entry refuses a file %s too, whatever the page checked', async (_label, name, bytes, status, code) => {
    const email = `entry-${name}@buyer.example.test`
    const body = new FormData()
    body.append(
      'payload',
      JSON.stringify({
        name: 'Buyer',
        email,
        message: 'x',
        consent: true,
        idempotencyKey: `b25-entry-${name}-0001`,
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    )
    body.append('attachments', new File([new Uint8Array(bytes)], name))
    const res = await env.worker.fetch(
      new Request(`${env.urlA}/_api/inquiry`, { method: 'POST', headers: { origin: env.urlA, 'x-inquiry-attachments': '1' }, body }),
    )
    expect(await res.json()).toMatchObject({ code })
    expect(res.status).toBe(status)
    expect(await inquiriesOf(email)).toHaveLength(0)
  })
})

function postJson(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return env.worker.fetch(
    new Request(`${env.urlA}/_api/inquiry`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: env.urlA,
        'x-inquiry-receipt-mode': 'durable-ref',
        'cf-connecting-ip': `203.0.113.${++ip}`,
        ...headers,
      },
      body: JSON.stringify({ name: 'Buyer', message: 'Quote please.', consent: true, 'cf-turnstile-response': 'test-turnstile-pass', ...body }),
    }),
  )
}

describe('B: the typed country is stored and wins over the network country', () => {
  it.each([
    ['json-name', 'Germany', 'DE'],
    ['json-chinese', '德国', 'DE'],
    ['json-code', 'br', 'BR'],
    ['json-alias', 'U.S.A.', 'US'],
    ['json-uk', 'UK', 'GB'],
    ['json-unknown', 'Narnia', 'JP'],
  ])('%s: %s', async (key, typed, stored) => {
    const email = `${key}@buyer.example.test`
    const res = await postJson({ email, country: typed, idempotencyKey: `b25-country-${key}` }, { 'cf-ipcountry': 'JP' })
    expect(res.status).toBe(202)
    const [row] = await inquiriesOf(email)
    expect(row?.buyer_country).toBe(stored)
    if (typed === 'Narnia') expect(row?.message).toContain('Narnia')
    else expect(row?.message).toBe('Quote please.')
  })

  it('a plain form post keeps the typed country too', async () => {
    const res = await env.worker.fetch(
      new Request(`${env.urlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: env.urlA, 'cf-ipcountry': 'JP' },
        body: new URLSearchParams({
          name: 'Buyer',
          email: 'form@buyer.example.test',
          message: 'Quote please.',
          country: 'Viet Nam',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        }).toString(),
      }),
    )
    expect(res.status).toBe(202)
    expect((await inquiriesOf('form@buyer.example.test'))[0]?.buyer_country).toBe('VN')
  })
})

describe('C: the reference the buyer sees is the one the seller has', () => {
  it('stores it, keeps it on update and exports it to this seller only', async () => {
    const res = await postJson({ email: 'ref@buyer.example.test', idempotencyKey: 'b25-reference-0001' })
    const { receiptRef } = (await res.json()) as { receiptRef: string }
    const [row] = await inquiriesOf('ref@buyer.example.test')
    expect(row?.receipt_ref).toBe(receiptRef)
    await sql(`UPDATE inquiry SET receipt_ref = 'INQ-0000000000000000' WHERE id = $1`, [row!.id])
    expect((await inquiriesOf('ref@buyer.example.test'))[0]?.receipt_ref).toBe(receiptRef)

    for (const [seller, seen] of [
      [SELLER_A, true],
      [SELLER_B, false],
    ] as const) {
      mocks.session.mockResolvedValue({ tenantId: seller.tenantId, userId: seller.userId })
      const csv = await (await getGrowth(new Request('http://admin.test/api/r3r4/growth?export=inquiries'))).text()
      expect(csv.includes(receiptRef)).toBe(seen)
      const hits = await searchMerchantRecords(adminDb, { tenantId: seller.tenantId, userId: seller.userId }, receiptRef.toLowerCase())
      expect(hits.filter((hit) => hit.kind === 'inquiry').map((hit) => hit.id)).toEqual(seen ? [row!.id] : [])
    }
  })
})
