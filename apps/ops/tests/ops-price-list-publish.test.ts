// A5-03 / A5-11: staff draft, price and publish a price list; the merchant price applies the markup, a published version
// is what usage is charged at, and every change is audited (real routes and migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/wallet-metering/price-lists/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const OPS = '0f500000-0000-4000-8000-000000000001'
const SUPPORT = '0f500000-0000-4000-8000-000000000003'
const OWNER = '0f500000-0000-4000-8000-0000000000a1'
const TENANT = '0f500000-0000-4000-8000-0000000000aa'
const ORIGIN = 'http://ops.test'

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}

async function post(body: Record<string, unknown>) {
  const response = await POST(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  )
  return { status: response.status, body: (await response.json()) as { id?: string; detailCode?: string } }
}

interface Listing {
  canWrite: boolean
  rates: { currency: string; date: string; rate: string; source: string }[]
  lists: { id: string; version: number; status: string; inEffect: boolean; publishedBy: string | null; items: { id: string; inputPrice: string }[] }[]
}
const list = async () => (await (await GET()).json()) as Listing

async function sql<T>(role: 'app_platform' | 'app_user', text: string, params: unknown[] = []) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    if (role === 'app_user') await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [TENANT, OWNER])
    return (await tx.query<T>(text, params)).rows
  })
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await sql(
    'app_platform',
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'price-a', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [TENANT],
  )
  await sql(
    'app_platform',
    `INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'ops'), ($2, '3@staff.test', 'support'), ($3, 'a@shop.test', 'a')`,
    [OPS, SUPPORT, OWNER],
  )
  await sql('app_platform', `INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'SUPPORT')`, [OPS, SUPPORT])
  await sql('app_platform', `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
  await sql(
    'app_platform',
    `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
     VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
  )
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('ops price lists', () => {
  it('drafts, prices and publishes a version that merchants are then charged at', async () => {
    await as(SUPPORT, 'SUPPORT')
    expect((await list()).canWrite).toBe(false)
    expect((await post({ action: 'create', markupBps: 3000, note: 'first list' })).status).toBe(403)

    await as(OPS, 'PLATFORM_ADMIN')
    const listId = (await post({ action: 'create', markupBps: 3000, note: 'first list' })).body.id as string
    expect((await post({ action: 'publish', priceListId: listId, reason: 'go live' })).body.detailCode).toBe('NO_ITEMS')
    const endpointId = (await sql<{ id: string }>('app_platform', 'SELECT id::text AS id FROM model_endpoint'))[0]?.id
    const item = { action: 'add_item', priceListId: listId, kind: 'MODEL', endpointId, code: 'platform-text-v1', inputCost: '1', outputCost: '2.5' }
    expect((await post({ ...item, inputCost: '-1' })).body.detailCode).toBe('INVALID_PRICE')
    expect((await post(item)).status).toBe(201)
    expect((await post(item)).body.detailCode).toBe('DUPLICATE_CODE')
    const fee = { action: 'add_item', priceListId: listId, kind: 'THIRD_PARTY', feeType: 'SMS', code: 'sms:my', unitCost: '0.5' }
    // Nothing charges a business verification: it cannot be priced, by type or by code
    expect((await post({ ...fee, feeType: 'KYB_CHECK', code: 'verification' })).status).toBe(400)
    expect((await post({ ...fee, code: 'kyb_check' })).body.detailCode).toBe('INVALID_CODE')
    expect((await post(fee)).status).toBe(201)

    // The merchant sees nothing while it is a draft
    expect(await sql('app_user', 'SELECT 1 FROM price_item')).toEqual([])
    expect((await post({ action: 'publish', priceListId: listId, effectiveFrom: '2020-01-01T00:00:00Z', reason: 'go live' })).body.detailCode).toBe(
      'EFFECTIVE_IN_PAST',
    )
    expect((await post({ action: 'publish', priceListId: listId, reason: 'go live' })).status).toBe(200)

    const seen = await list()
    expect(seen.lists).toMatchObject([{ version: 1, status: 'PUBLISHED', inEffect: true, publishedBy: 'ops' }])
    expect(
      await sql(
        'app_user',
        `SELECT code, input_price_per_mtok_micros::text AS input, output_price_per_mtok_micros::text AS output, unit_price_micros::text AS unit
           FROM price_item WHERE price_list_id = a5_price_list_in_effect(now()) ORDER BY code`,
      ),
    ).toEqual([
      { code: 'platform-text-v1', input: '1300000', output: '3250000', unit: null },
      { code: 'sms:my', input: null, output: null, unit: '650000' },
    ])
    const published = seen.lists[0]?.items[0]?.id
    expect((await post({ action: 'remove_item', priceListId: listId, itemId: published })).body.detailCode).toBe('ALREADY_PUBLISHED')

    // A dearer next version needs 30 days' notice
    const next = (await post({ action: 'create', markupBps: 3000, note: 'supplier raised prices' })).body.id as string
    await post({ ...item, priceListId: next, inputCost: '2' })
    expect((await post({ action: 'publish', priceListId: next, reason: 'raise' })).body.detailCode).toBe('INCREASE_NEEDS_30_DAYS')
    const later = new Date(Date.now() + 31 * 86_400_000).toISOString()
    expect((await post({ action: 'publish', priceListId: next, effectiveFrom: later, reason: 'raise' })).status).toBe(200)
    expect((await list()).lists.map((l) => [l.version, l.inEffect])).toEqual([
      [2, false],
      [1, true],
    ])

    const audit = await sql<{ action: string; n: number }>(
      'app_platform',
      `SELECT action, count(*)::int AS n FROM audit_log
        WHERE action LIKE 'billing.price_list_%' AND actor_type = 'STAFF' AND actor_id = $1::uuid GROUP BY action ORDER BY action`,
      [OPS],
    )
    expect(audit).toEqual([
      { action: 'billing.price_list_created', n: 2 },
      { action: 'billing.price_list_item_added', n: 3 },
      { action: 'billing.price_list_published', n: 2 },
    ])
  })

  it('records a dated exchange rate once, audited, for writer roles only', async () => {
    const rate = { action: 'record_rate', currency: 'MYR', date: new Date().toISOString().slice(0, 10), rate: '4.21', source: 'test reference' }
    await as(SUPPORT, 'SUPPORT')
    expect((await post(rate)).status).toBe(403)
    expect(await sql('app_platform', 'SELECT 1 FROM fx_rate')).toEqual([])

    await as(OPS, 'PLATFORM_ADMIN')
    expect((await post({ ...rate, rate: '0' })).body.detailCode).toBe('INVALID_RATE')
    expect((await post({ ...rate, currency: 'USD' })).status).toBe(400)
    expect((await post(rate)).status).toBe(201)
    expect((await post({ ...rate, rate: '5' })).body.detailCode).toBe('DUPLICATE_RATE')
    // The merchant side reads the same row
    expect(await sql('app_user', "SELECT rate::float AS rate FROM fx_rate WHERE quote_currency = 'MYR'")).toEqual([{ rate: 4.21 }])
    expect((await list()).rates).toEqual([{ currency: 'MYR', date: rate.date, rate: '4.21', source: 'test reference' }])
    expect(await sql('app_platform', "SELECT actor_id::text AS actor FROM audit_log WHERE action = 'billing.fx_rate_recorded'")).toEqual([{ actor: OPS }])
  })
})
