// D1-FORM-ANSWERS-REACH-SELLER: independent acceptance tests for what the buyer types into the optional form fields.
// Requests are the ones the published forms send; the inquiry is stored on the real schema (PGlite) and read back from the
// columns the seller's inquiry page shows (message, buyer country, requested quantity).
// Spec D1 goal: every piece of information a buyer leaves gets into the system, none is lost. D1-12: only name, email and need
// are required, so an optional field never blocks the inquiry.
// Everything is synthetic; no external network calls.

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `b0f00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), membershipId: uid(31), releaseId: 'rel-answers-a-1', slug: 'answers-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), membershipId: uid(32), releaseId: 'rel-answers-b-1', slug: 'answers-b' }
const SELLERS = [SELLER_A, SELLER_B]

let fx: TestDb
let edgeDb: Db
let artifact: CompiledReleaseArtifact

beforeAll(async () => {
  artifact = createStaticSiteRenderer().compileStaticSiteRelease(buildDemoCompileInput())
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

async function startStorefront() {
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
      files: artifact.files,
    })
    sites.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.set(seller.tenantId, `https://${host}`)
  }
  const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } })
  return { worker, urlA: urls.get(SELLER_A.tenantId)!, urlB: urls.get(SELLER_B.tenantId)! }
}

/** What the seller's inquiry page shows of each stored inquiry of this buyer. */
async function sellerSees(tenantId: string, buyerEmail: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ message: string; country: string | null; quantity: string | null }>(
      `SELECT message, trim(buyer_country::text) AS country, intake_signals->>'requestedQuantity' AS quantity
         FROM inquiry WHERE tenant_id = $1 AND buyer_email = $2`,
      [tenantId, buyerEmail],
    )
    return res.rows
  })
}

const NEED = 'Please quote warm white fixtures for a hotel.'
const HEADERS = { 'sec-fetch-site': 'same-origin', 'cf-ipcountry': 'DE', 'x-inquiry-receipt-mode': 'durable-ref' }

/** The request of a form block (site script, FormData). */
function formRequest(baseUrl: string, fields: Record<string, string>) {
  const body = new FormData()
  const all = { name: 'Clara Hoffmann', message: NEED, consent: 'on', 'cf-turnstile-response': 'test-turnstile-pass', ...fields }
  for (const [key, value] of Object.entries(all)) body.append(key, value)
  return new Request(`${baseUrl}/_api/inquiry`, { method: 'POST', headers: { ...HEADERS, origin: baseUrl }, body })
}

/** The request of the /inquiry page (inquiry-flow script, JSON). */
function inquiryPageRequest(baseUrl: string, email: string, idempotencyKey: string, country: string) {
  const body = {
    idempotencyKey,
    entryKind: 'CONTACT_FORM',
    buyerName: 'Clara Hoffmann',
    buyerEmail: email,
    name: 'Clara Hoffmann',
    email,
    country,
    message: NEED,
    landingPath: '/inquiry',
    consent: true,
    locale: 'en',
    'cf-turnstile-response': 'test-turnstile-pass',
  }
  return new Request(`${baseUrl}/_api/inquiry`, {
    method: 'POST',
    headers: { ...HEADERS, origin: baseUrl, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Either place on the seller's page is fine: the country field, or the buyer's words in the message. */
function expectCountryBrazil(row: { message: string; country: string | null }) {
  expect(row.country === 'BR' || row.message.includes('Brazil'), `seller sees country ${row.country} and message "${row.message}"`).toBe(true)
}

describe('What the buyer types in optional fields reaches the seller', () => {
  it('form block: the country the buyer typed is not replaced by the one guessed from the connection', async () => {
    const env = await startStorefront()
    const res = await env.worker.fetch(formRequest(env.urlA, { email: 'country@buyer.example.test', country: 'Brazil' }))
    expect(res.status).toBe(202)
    const rows = await sellerSees(SELLER_A.tenantId, 'country@buyer.example.test')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.message).toContain(NEED)
    expectCountryBrazil(rows[0]!)
  })

  it('/inquiry page: the country arrives, a repeated submission stays one inquiry, and another seller sees nothing', async () => {
    const env = await startStorefront()
    const email = 'country-page@buyer.example.test'
    for (let i = 0; i < 3; i++) {
      const res = await env.worker.fetch(inquiryPageRequest(env.urlA, email, 'answers-country-0001', 'Brazil'))
      expect(res.status).toBe(202)
    }
    const rows = await sellerSees(SELLER_A.tenantId, email)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.message).toContain(NEED)
    expectCountryBrazil(rows[0]!)
    expect(await sellerSees(SELLER_B.tenantId, email)).toHaveLength(0)
  })

  it.each(['500 pcs', '1,000', '300-500'])('a quantity written as "%s" does not block the inquiry and the seller sees it', async (quantity) => {
    const env = await startStorefront()
    const email = `quantity-${quantity.replace(/\W/g, '')}@buyer.example.test`
    const res = await env.worker.fetch(formRequest(env.urlA, { email, quantity }))
    expect(res.status).toBe(202)
    const rows = await sellerSees(SELLER_A.tenantId, email)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.message).toContain(NEED)
    const exact: Record<string, string> = { '500 pcs': '500', '1,000': '1000' }
    const visible = row.message.includes(quantity) || (exact[quantity] !== undefined && row.quantity === exact[quantity])
    expect(visible, `seller sees quantity ${row.quantity} and message "${row.message}"`).toBe(true)
  })

  it.each([
    { form: 'book-a-call', field: 'slot', value: 'Mon 10:00 CET' },
    { form: 'sample', field: 'address', value: '12 Example Street, Berlin' },
  ])('$form form: the $field the buyer entered reaches the seller', async ({ field, value }) => {
    const env = await startStorefront()
    const email = `${field}@buyer.example.test`
    const res = await env.worker.fetch(formRequest(env.urlA, { email, [field]: value }))
    expect(res.status).toBe(202)
    const rows = await sellerSees(SELLER_A.tenantId, email)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.message).toContain(NEED)
    expect(rows[0]!.message).toContain(value)
  })

  it('empty fields add nothing, a plain number stays the requested quantity, and technical fields never show up', async () => {
    const env = await startStorefront()
    const email = 'empty@buyer.example.test'
    const res = await env.worker.fetch(formRequest(env.urlA, { email, country: '', company: '', slot: '', address: '', quantity: '400' }))
    expect(res.status).toBe(202)
    expect(await sellerSees(SELLER_A.tenantId, email)).toStrictEqual([{ message: NEED, country: 'DE', quantity: '400' }])
  })
})
