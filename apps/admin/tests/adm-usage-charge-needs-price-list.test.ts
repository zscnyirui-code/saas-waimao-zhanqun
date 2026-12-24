// A5-03 / A5-04: only staff publish prices. A usage charge with no list or exchange rate in effect is refused and writes
// nothing (real route, migrations and `admin` database entry).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST } from '@/app/api/wallet/usage/charge/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('metered charges use only what staff published', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[] = []) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const charge = async (name: string, key: string, taskKey = 'inquiry.ai_reply_draft') => {
    who.session = people[name] ?? null
    const res = await POST(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey, idempotencyKey: key }),
      }),
    )
    return { status: res.status, code: ((await res.json()) as { code?: string }).code }
  }
  const written = async () =>
    (
      await sql(
        `SELECT (SELECT count(*)::int FROM price_list WHERE status = 'PUBLISHED') AS lists, (SELECT count(*)::int FROM fx_rate) AS rates,
                (SELECT count(*)::int FROM model_endpoint) AS models, (SELECT count(*)::int FROM staff_account) AS staff,
                (SELECT count(*)::int FROM usage_charge) AS charges`,
      )
    )[0]
  const credit = async (name: string, currency: string, micros: string) => {
    const tenantId = people[name]?.tenantId
    await sql('INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, $2)', [tenantId, currency])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, $2, $3::bigint, 'launch credit', $4::uuid, $5)",
      [tenantId, currency, micros, staffId, `grant-${name}`],
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, role] of [
      ['sales', 'SALES'],
      ['viewer', 'VIEWER'],
      ['ringgit', 'OWNER'],
    ] as const) {
      const slug = name === 'ringgit' ? 'ringgit' : 'acme'
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [slug],
      )
      const tenantId = (await sql<{ id: string }>('SELECT id::text AS id FROM tenant WHERE slug = $1', [slug]))[0]?.id ?? ''
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
      people[name] = { tenantId, userId }
    }
    await credit('sales', 'USD', '1000000')
    await credit('ringgit', 'MYR', '1000000')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('refuses and writes nothing while no price list is in effect', async () => {
    const before = await written()
    expect(await charge('sales', 'no-list-1')).toEqual({ status: 409, code: 'price_list_unavailable' })
    expect((await charge('viewer', 'no-list-2')).status).toBe(403)
    expect(await written()).toEqual(before)
  })

  it('charges the published price, and refuses a non-USD wallet until a rate is recorded', async () => {
    const list = await id('INSERT INTO price_list (version, effective_from) VALUES (1, now())')
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
       VALUES ($1::uuid, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 100000, 130000)`,
      [list],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2::uuid WHERE id = $1::uuid", [list, staffId])
    const publish = 'social.aggregator_publish'
    expect((await charge('sales', 'priced-1', publish)).status).toBe(201)

    const before = await written()
    expect(await charge('ringgit', 'myr-1', publish)).toEqual({ status: 409, code: 'fx_rate_unavailable' })
    expect(await written()).toEqual(before)

    await sql("INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES (current_date, 'MYR', 4, 'test')")
    expect((await charge('ringgit', 'myr-2', publish)).status).toBe(201)
    const charged = await sql<{ amount: string }>('SELECT amount_micros::text AS amount FROM usage_charge WHERE tenant_id = $1::uuid', [
      people.ringgit?.tenantId,
    ])
    expect(charged).toEqual([{ amount: '520000' }])
  })
})
