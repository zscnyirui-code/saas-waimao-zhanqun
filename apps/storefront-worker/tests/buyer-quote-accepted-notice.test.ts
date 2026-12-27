// A6-03: the buyer's acceptance, sent to the real storefront route, tells the merchant's members once each.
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

function post(host: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(
    new Request(`https://${host}/_api/quote/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `https://${host}`, 'sec-fetch-site': 'same-origin', ...headers },
      body: JSON.stringify(body ?? {}),
    }),
  )
}

const accept = (host: string, token: string) => post(host, `${token}/accept`, { acceptedByName: 'Clara Hoffmann', revision: 1 })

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

describe('A6-03 quote accepted notice', () => {
  const ADMIN = uid(21)
  const SALES = uid(22)
  const EDITOR = uid(23)
  const rows = () =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ tenant_id: string; user_id: string; emails: number }>(
        `SELECT n.tenant_id, n.user_id, (SELECT count(*)::int FROM notification_delivery d WHERE d.notification_id = n.id) AS emails
           FROM notification n WHERE n.event_type = 'quote.accepted' ORDER BY n.user_id`,
      )
      return res.rows.map((r) => [r.tenant_id, r.user_id, r.emails])
    })

  it('one notice for owner and admin, none for others or a switched-off e-mail, none again on a repeated accept', async () => {
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [id, role] of [
        [ADMIN, 'ADMIN'],
        [SALES, 'SALES'],
        [EDITOR, 'EDITOR'],
      ] as const) {
        await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, 'Member')`, [id, `${id}@respond.example`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')`, [A.tenantId, id, role])
      }
      await tx.query(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1::uuid, $2::uuid, 'quote.accepted', '{}')`, [
        A.tenantId,
        ADMIN,
      ])
    })
    const quote = await sendQuote(A)
    expect((await accept(hostA, quote.token)).status).toBe(200)
    expect((await accept(hostA, quote.token)).status).toBe(200)
    expect(await rows()).toEqual([
      [A.tenantId, A.ownerId, 1],
      [A.tenantId, ADMIN, 0],
    ])
  })
})
