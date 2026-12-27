// The refusal of a link on a host outside the platform list carries its own reason code.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as createRequest } from '../src/app/api/payment-requests/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uid = (n: number) => `73000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const ORIGIN = 'https://merchant.example.test'
const QUOTE = uid(41)

const post = (paymentLinkUrl: string, key: string) =>
  createRequest(
    new Request(`${ORIGIN}/api/payment-requests`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteId: QUOTE,
        method: 'PAYMENT_LINK',
        paymentLinkUrl,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        idempotencyKey: key,
      }),
    }),
  )

describe('payment link host refusal', () => {
  let fx: TestDb
  let db: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
        VALUES ('${A.tenantId}', 'link-a', 'Link A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@link.example', 'A');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label, enabled) VALUES ('off.example.test', 'Off', false);
      COMMIT;
    `)
    await db.asTenant({ ...A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency) VALUES ($1::uuid, $2::uuid, 'PROFORMA', 'USD')`, [QUOTE, A.tenantId])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 'Lamp', 1, 1000, 'MANUAL')`,
        [A.tenantId, QUOTE],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2::uuid, valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to('link-token-0000000000000', 'UTF8')) WHERE id = $1::uuid`,
        [QUOTE, A.userId],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1::uuid, $2::uuid, '{"seller":"x"}')`, [A.tenantId, QUOTE])
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue(A)
    getDb.mockReset().mockResolvedValue(db)
  })

  it.each([
    ['a host that is not listed', 'https://paypal.me/shop', 'link-unlisted-000001'],
    ['a listed host that is switched off', 'https://off.example.test/shop', 'link-disabled-000001'],
  ])('answers 400 with the reason for %s', async (_name, url, key) => {
    const res = await post(url, key)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid_input', reason: 'payment_link_host_not_allowed' })
  })

  it('says a request already exists when the same quote is asked for again', async () => {
    await fx.admin.exec(
      "BEGIN; SET LOCAL ROLE app_platform; INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING; COMMIT;",
    )
    expect((await post('https://buy.stripe.com/a', 'link-again-000000001')).status).toBe(201)
    for (const key of ['link-again-000000001', 'link-again-000000002']) {
      const res = await post('https://buy.stripe.com/a', key)
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ reason: 'payment_request_exists' })
    }
  })

  it('does not blame the list for a link refused for its shape', async () => {
    const res = await post('https://paypal.me:8443/shop', 'link-with-port-00001')
    expect(res.status).toBe(400)
    expect(await res.json()).not.toHaveProperty('reason')
  })
})
