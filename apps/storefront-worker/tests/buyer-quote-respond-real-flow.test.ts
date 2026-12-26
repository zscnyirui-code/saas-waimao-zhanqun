// SITE-BUYER-QUOTE-RESPOND-REAL (E1-06, E1-09): the buyer opens and accepts a quote from the signed link, stored in the database.
// Independent acceptance test. Expected values come from the E1 spec, migration 0610 and the "Public contract" of the lane:
//   POST /_api/quote/<token>/view    records the first view once; the GET never writes
//   POST /_api/quote/<token>/accept  JSON { acceptedByName, revision }; idempotent
// Merchant-side checks read through the merchant's own tenant session, the way the quote list does.

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `b9f00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), ownerId: uid(11) }
const B = { tenantId: uid(2), ownerId: uid(12) }
type Merchant = typeof A

interface SentQuote {
  readonly id: string
  readonly token: string
  readonly merchant: Merchant
}

interface StoredQuote {
  readonly status: string
  readonly first_viewed_at: string | null
  readonly accepted_at: string | null
}

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let hostA: string
let hostB: string
let worker: ReturnType<typeof createStorefrontWorker>
let seq = 100

/** Issues a quote exactly as the merchant does: draft, line, approval by the owner, frozen version. */
async function sendQuote(merchant: Merchant, revises?: SentQuote): Promise<SentQuote> {
  seq += 1
  const id = uid(seq)
  const token = revises?.token ?? `respond-real-flow-token-${seq}-abcdefghij`
  await adminDb.asTenant({ tenantId: merchant.tenantId, userId: merchant.ownerId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `INSERT INTO quote (id, tenant_id, kind, currency, created_by, revises_quote_id)
       VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid, $4::uuid)`,
      [id, merchant.tenantId, merchant.ownerId, revises?.id ?? null],
    )
    await tx.query(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
       VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Solar Street Light 120W', 10, 'pcs', $3, 'MANUAL')`,
      [merchant.tenantId, id, revises ? 12000 : 9500],
    )
    if (revises) {
      await tx.query(`UPDATE quote SET status = 'REVISED' WHERE tenant_id = $1::uuid AND id = $2::uuid`, [merchant.tenantId, revises.id])
    }
    await tx.query(
      `UPDATE quote
          SET status = 'SENT', approved_by = $1::uuid, valid_until = now() + interval '14 days',
              public_token_hash = sha256(convert_to($2, 'UTF8'))
        WHERE tenant_id = $3::uuid AND id = $4::uuid`,
      [merchant.ownerId, token, merchant.tenantId, id],
    )
    await tx.query(
      `INSERT INTO quote_version (tenant_id, quote_id, document)
       VALUES ($1::uuid, $2::uuid, '{"sellerLegalName":"Respond Export Ltd.","lines":[]}'::jsonb)`,
      [merchant.tenantId, id],
    )
  })
  return { id, token, merchant }
}

async function stored(quote: SentQuote): Promise<StoredQuote> {
  return adminDb.asTenant({ tenantId: quote.merchant.tenantId, userId: quote.merchant.ownerId, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<StoredQuote>(
      `SELECT status, first_viewed_at::text AS first_viewed_at, accepted_at::text AS accepted_at
         FROM quote WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [quote.merchant.tenantId, quote.id],
    )
    const row = res.rows[0]
    if (!row) throw new Error('quote fixture is missing')
    return row
  })
}

/** Notes attached to the quote, as the merchant can read them: the accepting buyer's name is kept here. */
async function notes(quote: SentQuote): Promise<readonly string[]> {
  return adminDb.asTenant({ tenantId: quote.merchant.tenantId, userId: quote.merchant.ownerId, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<{ body: string }>(`SELECT body FROM quote_comment WHERE tenant_id = $1::uuid AND quote_id = $2::uuid`, [
      quote.merchant.tenantId,
      quote.id,
    ])
    return res.rows.map((r) => r.body)
  })
}

/** Moves valid_until into the past. Time travel only: the guard rightly forbids it to every application role. */
async function expire(quote: SentQuote): Promise<void> {
  await fx.admin.transaction(async (tx) => {
    await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
    // Forced RLS hides every quote from the table owner, so the update runs as the platform role.
    await tx.query('SET LOCAL ROLE app_platform')
    const moved = await tx.query<{ id: string }>(`UPDATE quote SET valid_until = now() - interval '1 minute' WHERE id = $1::uuid RETURNING id::text AS id`, [
      quote.id,
    ])
    expect(moved.rows, 'the fixture must expire exactly this quote').toEqual([{ id: quote.id }])
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
  })
}

function get(host: string, token: string): Promise<Response> {
  return worker.fetch(new Request(`https://${host}/_api/quote/${token}`))
}

function post(host: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(
    new Request(`https://${host}/_api/quote/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `https://${host}`, 'sec-fetch-site': 'same-origin', ...headers },
      body: JSON.stringify(body ?? {}),
    }),
  )
}

const view = (host: string, token: string) => post(host, `${token}/view`)
const accept = (host: string, token: string, body: unknown = { acceptedByName: 'Clara Hoffmann', revision: 1 }) => post(host, `${token}/accept`, body)

async function expectRefusal(res: Response, status: number, code: string): Promise<void> {
  const payload = (await res.json()) as { code?: string; message?: string }
  expect({ status: res.status, code: payload.code }).toEqual({ status, code })
  expect(payload.message ?? '').not.toBe('')
}

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations() })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [merchant, name] of [
      [A, 'alpha'],
      [B, 'bravo'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, $3, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [merchant.tenantId, `respond-${name}`, `Respond ${name} Ltd.`],
      )
      await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1::uuid, $2, $3, now())`, [
        merchant.ownerId,
        `${name}@respond.example`,
        name,
      ])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [
        merchant.tenantId,
        merchant.ownerId,
      ])
    }
  })

  const runtime = createPlatformBackendRuntime()
  const renderer = createStaticSiteRenderer()
  const demo = buildDemoCompileInput()
  hostA = runtime.siteEngine.allocatePlatformSubdomain(A.tenantId, 'respond-alpha')
  hostB = runtime.siteEngine.allocatePlatformSubdomain(B.tenantId, 'respond-bravo')
  for (const [merchant, host, releaseId] of [
    [A, hostA, 'rel-respond-a-1'],
    [B, hostB, 'rel-respond-b-1'],
  ] as const) {
    const release = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId: merchant.tenantId,
      releaseId,
      baseUrl: `https://${host}`,
      buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
    })
    await runtime.siteEngine.publishStaticRelease({ tenantId: merchant.tenantId, releaseId, trustLevel: 'T2', files: release.files })
  }
  worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb } })
}, 180_000)

afterAll(async () => {
  await fx?.close()
})

describe('buyer opens the quote', () => {
  it('records the first view once, and the merchant sees the quote as viewed', async () => {
    const quote = await sendQuote(A)
    const first = await view(hostA, quote.token)
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toContain('no-store')
    expect(first.headers.get('x-robots-tag')).toContain('noindex')
    expect(first.headers.get('set-cookie')).toBeNull()
    const body = (await first.json()) as { status: string; firstViewedAtIso: string }
    expect(body.status).toBe('VIEWED')

    const afterFirst = await stored(quote)
    expect(afterFirst.status).toBe('VIEWED')
    expect(afterFirst.first_viewed_at).not.toBeNull()
    expect(Date.parse(body.firstViewedAtIso)).toBe(new Date(String(afterFirst.first_viewed_at)).getTime())

    const again = await view(hostA, quote.token)
    expect(again.status).toBe(200)
    expect(((await again.json()) as { firstViewedAtIso: string }).firstViewedAtIso).toBe(body.firstViewedAtIso)
    expect(await stored(quote)).toEqual(afterFirst)
  })

  it('GET stays read-only: reading the quote, even repeatedly, records nothing', async () => {
    const quote = await sendQuote(A)
    for (let i = 0; i < 2; i += 1) {
      const res = await get(hostA, quote.token)
      expect(res.status).toBe(200)
      expect(((await res.json()) as { status: string }).status).toBe('SENT')
    }
    expect(await stored(quote)).toEqual({ status: 'SENT', first_viewed_at: null, accepted_at: null })
  })

  it('answers 405 to GET on the view and accept addresses and records nothing', async () => {
    const quote = await sendQuote(A)
    for (const action of ['view', 'accept']) {
      await expectRefusal(await get(hostA, `${quote.token}/${action}`), 405, 'invalid_input')
    }
    expect((await stored(quote)).status).toBe('SENT')
  })
})

describe('buyer accepts the quote', () => {
  it('stores the acceptance and the name; the merchant and the reopened page both see ACCEPTED', async () => {
    const quote = await sendQuote(A)
    expect((await view(hostA, quote.token)).status).toBe(200)
    const res = await accept(hostA, quote.token, { acceptedByName: '  Clara Hoffmann  ', revision: 1 })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(res.headers.get('set-cookie')).toBeNull()
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({ status: 'ACCEPTED', revision: 1, alreadyAccepted: false })
    expect(body.quoteNumber).toMatch(/^QT-\d{4}-\d{4}$/)

    const row = await stored(quote)
    expect(row.status).toBe('ACCEPTED')
    expect(new Date(String(row.accepted_at)).getTime()).toBe(Date.parse(String(body.acceptedAtIso)))
    const kept = await notes(quote)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toContain('Clara Hoffmann')

    const reopened = (await (await get(hostA, quote.token)).json()) as { status: string; acceptedAtIso: string }
    expect(reopened).toMatchObject({ status: 'ACCEPTED', acceptedAtIso: body.acceptedAtIso })
  })

  it('can be accepted without a recorded view, and a later view does not undo it', async () => {
    const quote = await sendQuote(A)
    expect((await accept(hostA, quote.token)).status).toBe(200)
    const accepted = await stored(quote)
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.first_viewed_at).not.toBeNull()

    const late = await view(hostA, quote.token)
    expect(late.status).toBe(200)
    expect(((await late.json()) as { status: string }).status).toBe('ACCEPTED')
    expect(await stored(quote)).toEqual(accepted)
  })

  it('a repeated accept is harmless: same answer, first time and first name kept, even after the validity date', async () => {
    const quote = await sendQuote(A)
    const first = (await (await accept(hostA, quote.token)).json()) as Record<string, unknown>
    const row = await stored(quote)
    expect(row.status).toBe('ACCEPTED')

    const repeat = await accept(hostA, quote.token, { acceptedByName: 'Someone Else', revision: 1 })
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual({ ...first, alreadyAccepted: true })
    await expire(quote)
    const late = await accept(hostA, quote.token)
    expect(late.status).toBe(200)
    expect(await late.json()).toEqual({ ...first, alreadyAccepted: true })

    expect(await stored(quote)).toEqual(row)
    const kept = await notes(quote)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toContain('Clara Hoffmann')
  })

  it('two simultaneous accepts store one acceptance', async () => {
    const quote = await sendQuote(A)
    const answers = await Promise.all([accept(hostA, quote.token), accept(hostA, quote.token)])
    expect(answers.map((r) => r.status)).toEqual([200, 200])
    const bodies = (await Promise.all(answers.map((r) => r.json()))) as { alreadyAccepted: boolean; acceptedAtIso: string }[]
    expect(bodies.map((b) => b.alreadyAccepted).sort()).toEqual([false, true])
    expect(bodies[0]?.acceptedAtIso).toBe(bodies[1]?.acceptedAtIso)
    expect(await notes(quote)).toHaveLength(1)
  })
})

describe('refusals leave the quote untouched', () => {
  it('expired quote: view and accept answer 404 not_found', async () => {
    const quote = await sendQuote(A)
    await expire(quote)
    await expectRefusal(await view(hostA, quote.token), 404, 'not_found')
    await expectRefusal(await accept(hostA, quote.token), 404, 'not_found')
    expect(await stored(quote)).toEqual({ status: 'SENT', first_viewed_at: null, accepted_at: null })
    expect(await notes(quote)).toEqual([])
  })

  it('withdrawn link: view and accept answer 404 not_found', async () => {
    const quote = await sendQuote(A)
    await adminDb.asTenant({ tenantId: A.tenantId, userId: A.ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE quote SET public_token_hash = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid`, [A.tenantId, quote.id])
    })
    await expectRefusal(await view(hostA, quote.token), 404, 'not_found')
    await expectRefusal(await accept(hostA, quote.token), 404, 'not_found')
    expect((await stored(quote)).status).toBe('SENT')
  })

  it('superseded version: a page still showing v1 cannot accept v2 unseen (409 conflict); accepting v2 works', async () => {
    const v1 = await sendQuote(A)
    const v2 = await sendQuote(A, v1)
    await expectRefusal(await accept(hostA, v1.token, { acceptedByName: 'Clara Hoffmann', revision: 1 }), 409, 'conflict')
    expect((await stored(v1)).status).toBe('REVISED')
    expect((await stored(v2)).accepted_at).toBeNull()
    expect(await notes(v2)).toEqual([])

    const res = await accept(hostA, v2.token, { acceptedByName: 'Clara Hoffmann', revision: 2 })
    expect(res.status).toBe(200)
    expect((await stored(v2)).status).toBe('ACCEPTED')
    expect((await stored(v1)).status).toBe('REVISED')
  })

  it('wrong token: 404 not_found, no quote of the shop changes', async () => {
    const quote = await sendQuote(A)
    for (const token of ['forged-respond-token-0123456789', `${quote.token}x`, 'short']) {
      await expectRefusal(await view(hostA, token), 404, 'not_found')
      await expectRefusal(await accept(hostA, token), 404, 'not_found')
    }
    expect((await stored(quote)).status).toBe('SENT')
  })

  it("another merchant's site cannot view or accept with this token: 404 not_found, both merchants' quotes unchanged", async () => {
    const quoteA = await sendQuote(A)
    const quoteB = await sendQuote(B)
    await expectRefusal(await view(hostB, quoteA.token), 404, 'not_found')
    await expectRefusal(await accept(hostB, quoteA.token), 404, 'not_found')
    await expectRefusal(await accept(hostA, quoteB.token), 404, 'not_found')
    for (const quote of [quoteA, quoteB]) {
      expect(await stored(quote)).toEqual({ status: 'SENT', first_viewed_at: null, accepted_at: null })
      expect(await notes(quote)).toEqual([])
    }
    expect((await accept(hostB, quoteB.token)).status).toBe(200)
    expect((await stored(quoteB)).status).toBe('ACCEPTED')
    expect((await stored(quoteA)).status).toBe('SENT')
  })

  it('a request sent from a foreign website is refused with 403 forbidden', async () => {
    const quote = await sendQuote(A)
    const foreign = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }
    const body = { acceptedByName: 'Clara Hoffmann', revision: 1 }
    await expectRefusal(await post(hostA, `${quote.token}/accept`, body, foreign), 403, 'forbidden')
    await expectRefusal(await post(hostA, `${quote.token}/view`, {}, foreign), 403, 'forbidden')
    expect((await stored(quote)).status).toBe('SENT')
  })

  it('missing or unusable details are refused with a specific code', async () => {
    const quote = await sendQuote(A)
    await expectRefusal(await accept(hostA, quote.token, { revision: 1 }), 400, 'invalid_input')
    await expectRefusal(await accept(hostA, quote.token, { acceptedByName: '   ', revision: 1 }), 400, 'invalid_input')
    await expectRefusal(await accept(hostA, quote.token, { acceptedByName: 'Clara Hoffmann' }), 400, 'invalid_input')
    await expectRefusal(await accept(hostA, quote.token, { acceptedByName: 'x'.repeat(121), revision: 1 }), 422, 'validation_failed')
    await expectRefusal(await post(hostA, `${quote.token}/accept`, {}, { 'content-type': 'text/plain' }), 415, 'invalid_input')
    expect((await stored(quote)).status).toBe('SENT')
    expect(await notes(quote)).toEqual([])
  })
})
