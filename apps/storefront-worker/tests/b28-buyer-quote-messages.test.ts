// E1-06: the buyer writes a message on the quote page. Real migrations, the storefront worker and the edge role.
// A link reaches the messages of its own quote only.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { acceptPublicQuoteInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `b2800000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), ownerId: uid(11) }
const B = { tenantId: uid(2), ownerId: uid(12) }

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let hostA: string
let hostB: string
let worker: ReturnType<typeof createStorefrontWorker>
let seq = 100

async function sendQuote(merchant: typeof A): Promise<{ id: string; token: string }> {
  seq += 1
  const id = uid(seq)
  const token = `b28-buyer-message-token-${seq}-abcdefghij`
  await adminDb.asTenant({ tenantId: merchant.tenantId, userId: merchant.ownerId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1::uuid, $2::uuid, 'QUOTE', 'USD', $3::uuid)`, [
      id,
      merchant.tenantId,
      merchant.ownerId,
    ])
    await tx.query(
      `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
       VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Solar Street Light 120W', 10, 'pcs', 9500, 'MANUAL')`,
      [merchant.tenantId, id],
    )
    await tx.query(
      `UPDATE quote SET status = 'SENT', approved_by = $1::uuid, valid_until = now() + interval '14 days', public_token_hash = sha256(convert_to($2, 'UTF8'))
        WHERE tenant_id = $3::uuid AND id = $4::uuid`,
      [merchant.ownerId, token, merchant.tenantId, id],
    )
    await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1::uuid, $2::uuid, '{"lines":[]}'::jsonb)`, [merchant.tenantId, id])
  })
  return { id, token }
}

let ip = 0
function call(host: string, token: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(
    new Request(`https://${host}/_api/quote/${token}/messages`, {
      ...(body === undefined ? {} : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
      headers: {
        'content-type': 'application/json',
        origin: `https://${host}`,
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': `203.0.113.${ip}`,
        ...headers,
      },
    }),
  )
}
const bodies = async (res: Response) => ((await res.json()) as { messages: { body: string }[] }).messages.map((m) => m.body)

/** Direct SQL as the edge role holding `token`: what the row policies alone allow. */
async function asBuyer<T>(merchant: typeof A, token: string, text: string, params: unknown[]) {
  return edgeDb.asPublic({ tenantId: merchant.tenantId }, async (tx) => {
    await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })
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
        [merchant.tenantId, `msg-${name}`, `Message ${name} Ltd.`],
      )
      await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1::uuid, $2, $3, now())`, [
        merchant.ownerId,
        `${name}@msg.example`,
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
  hostA = runtime.siteEngine.allocatePlatformSubdomain(A.tenantId, 'msg-alpha')
  hostB = runtime.siteEngine.allocatePlatformSubdomain(B.tenantId, 'msg-bravo')
  for (const [merchant, host, releaseId] of [
    [A, hostA, 'rel-msg-a-1'],
    [B, hostB, 'rel-msg-b-1'],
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

describe('buyer messages on a quote', () => {
  it('stores a message and shows it to the holder of that quote link only', async () => {
    ip += 1
    const one = await sendQuote(A)
    const two = await sendQuote(A)
    const posted = await call(hostA, one.token, { body: '  Can you ship by air?  ' })
    expect(posted.status).toBe(201)
    expect(posted.headers.get('cache-control')).toContain('no-store')
    expect((await call(hostA, two.token, { body: 'Second quote question' })).status).toBe(201)

    expect(await bodies(await call(hostA, one.token))).toEqual(['Can you ship by air?'])
    expect(await bodies(await call(hostA, two.token))).toEqual(['Second quote question'])
  })

  it('the row policies keep one link away from the messages of another quote', async () => {
    ip += 1
    const one = await sendQuote(A)
    const two = await sendQuote(A)
    await call(hostA, two.token, { body: 'Only for quote two' })
    expect(await asBuyer(A, one.token, 'SELECT body FROM quote_comment WHERE quote_id = $1::uuid', [two.id])).toEqual([])
    await expect(
      asBuyer(A, one.token, 'INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ($1::uuid, $2::uuid, $3)', [A.tenantId, two.id, 'planted']),
    ).rejects.toThrow(/row-level security/)
    // Without a token nothing is readable.
    expect(await asBuyer(A, '', 'SELECT body FROM quote_comment', [])).toEqual([])
  })

  it('refuses a foreign or expired link, another site, another origin and oversized text', async () => {
    ip += 1
    const one = await sendQuote(A)
    expect((await call(hostA, 'not-a-quote-token-0123456789', { body: 'hello' })).status).toBe(404)
    expect((await call(hostB, one.token, { body: 'hello' })).status).toBe(404)
    expect((await call(hostB, one.token)).status).toBe(404)
    expect((await call(hostA, one.token, { body: 'hello' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await call(hostA, one.token, { body: '   ' })).status).toBeGreaterThanOrEqual(400)
    expect((await call(hostA, one.token, { body: 'x'.repeat(2001) })).status).toBe(422)
    await fx.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE quote SET valid_until = now() - interval '1 minute' WHERE id = $1::uuid`, [one.id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
    })
    expect((await call(hostA, one.token, { body: 'too late' })).status).toBe(404)
    expect((await call(hostA, one.token)).status).toBe(404)
  })

  it('does not show the acceptance note as a message, and keeps what the buyer wrote', async () => {
    ip += 1
    const one = await sendQuote(A)
    await call(hostA, one.token, { body: 'Before accepting' })
    await acceptPublicQuoteInDb(edgeDb, { tenantId: A.tenantId }, one.token, { acceptedByName: 'Clara', revision: 1 })
    // The same words typed by the buyer are a message like any other.
    await call(hostA, one.token, { body: 'Quote v1 accepted by: me' })
    expect(await bodies(await call(hostA, one.token))).toEqual(['Before accepting', 'Quote v1 accepted by: me'])
  })

  it('limits how many messages one address sends', async () => {
    ip += 1
    const one = await sendQuote(A)
    const statuses: number[] = []
    for (let i = 0; i < 12; i += 1) statuses.push((await call(hostA, one.token, { body: `message ${i}` })).status)
    expect(statuses[0]).toBe(201)
    expect(statuses.at(-1)).toBe(429)
  })
})
