// A task with no published price of its own is refused, not charged at another item's price (real route and migrations).
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/wallet/usage/charge/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uid = (n: number) => `14060000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const STAFF = uid(99)
const ORIGIN = 'https://merchant.example.test'
let fx: TestDb
const platform = (text: string) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, unknown>>(text)).rows
  })
const charge = async (taskKey: string, idempotencyKey: string) => {
  const res = await POST(
    new Request(`${ORIGIN}/api/wallet/usage/charge`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ taskKey, idempotencyKey }),
    }),
  )
  return { status: res.status, code: ((await res.json()) as { code?: string }).code }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))
  currentSession.mockResolvedValue(A)
  await platform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${A.tenantId}', 'own-a', 'Own A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE')`)
  await platform(`INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@own.example', 'A'), ('${STAFF}', 's@own.example', 'S')`)
  await platform(`INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN')`)
  await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE')`)
  await platform(`INSERT INTO wallet (tenant_id, currency) VALUES ('${A.tenantId}', 'USD')`)
  await platform(`INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
    VALUES ('${A.tenantId}', 'USD', 1000000, 'launch credit', '${STAFF}', 'grant-own')`)
  const [list] = await platform('INSERT INTO price_list (version, effective_from) VALUES (1, now()) RETURNING id::text AS id')
  await platform(`INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('${list?.id}', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 100000, 130000),
           ('${list?.id}', 3000, 'THIRD_PARTY', 'kyb_check', 'COUNT', 'KYB_CHECK', 500000, 650000)`)
  await platform(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${STAFF}' WHERE id = '${list?.id}'`)
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
})

it.each(['inquiry.ai_reply_draft', 'kyb.entity_check'])('refuses %s (no price of its own, or free) and writes nothing', async (task) => {
  expect(await charge(task, `own-${task}`)).toEqual({ status: 409, code: 'tariff_unavailable' })
  expect(await platform('SELECT 1 FROM usage_charge')).toEqual([])
})

it('charges the task that has one, and replays it', async () => {
  expect((await charge('social.aggregator_publish', 'own-publish')).status).toBe(201)
  expect((await charge('social.aggregator_publish', 'own-publish')).status).toBe(200)
})

it('does not charge a model task at another model’s price', async () => {
  const [endpoint] = await platform(`INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('big', 'neutral', 'big-text', 'https://model.example.test/v1', 'VENDOR', 'SG') RETURNING id::text AS id`)
  const [next] = await platform('INSERT INTO price_list (version, effective_from) VALUES (2, now()) RETURNING id::text AS id')
  await platform(`INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
      input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
    VALUES ('${next?.id}', 3000, 'MODEL', 'big-v1', 'TOKEN', '${endpoint?.id}', 'neutral', 'big-text', 'SG', 100000000, 200000000, 130000000, 260000000)`)
  await platform(`UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${STAFF}' WHERE id = '${next?.id}'`)
  expect(await charge('inquiry.ai_reply_draft', 'own-big')).toEqual({ status: 409, code: 'tariff_unavailable' })
  expect(await platform("SELECT 1 FROM usage_charge WHERE idempotency_key = 'own-big'")).toEqual([])
})
