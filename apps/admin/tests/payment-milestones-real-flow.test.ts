// /payments（#72）：收款对话框只给报价已存付款计划里的里程碑；不存在的里程碑接口报 400，不是 503。
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as createRequest } from '../src/app/api/payment-requests/route'
import { listMerchantQuotesAndPayments } from '../src/server/merchant-quotes-payments'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uid = (n: number) => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const B = { tenantId: uid(2), userId: uid(21) }
const ORIGIN = 'https://merchant.example.test'
const PLAIN = uid(41)
const SPLIT = uid(42)
const LINK = uid(23)

const post = (quoteId: string, milestoneSeq: number, key: string) =>
  createRequest(
    new Request(`${ORIGIN}/api/payment-requests`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteId,
        milestoneSeq,
        method: 'PAYMENT_LINK',
        paymentLinkId: LINK,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        idempotencyKey: key,
      }),
    }),
  )

describe('payment request milestones', () => {
  let fx: TestDb
  let db: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'mile-a', 'Mile A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'mile-b', 'Mile B', '乙', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@mile.example', 'A'), ('${B.userId}', 'b@mile.example', 'B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING;
      COMMIT;
    `)
    await db.asTenant({ ...A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
         VALUES ($1::uuid, $2::uuid, 'URL', 'Link', 'https://buy.stripe.com/mile', $3::uuid)`,
        [LINK, A.tenantId, A.userId],
      )
      for (const [i, quote] of [PLAIN, SPLIT].entries()) {
        await tx.query(`INSERT INTO quote (id, tenant_id, kind, currency) VALUES ($1::uuid, $2::uuid, 'PROFORMA', 'USD')`, [quote, A.tenantId])
        await tx.query(
          `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
           VALUES ($1::uuid, $2::uuid, 'Lamp', 1, 1000, 'MANUAL')`,
          [A.tenantId, quote],
        )
        await tx.query(
          `UPDATE quote SET status = 'SENT', approved_by = $2::uuid, valid_until = now() + interval '14 days',
                  public_token_hash = sha256(convert_to($3, 'UTF8')) WHERE id = $1::uuid`,
          [quote, A.userId, `mile-token-000000000000${i}`],
        )
        await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1::uuid, $2::uuid, '{"seller":"x"}')`, [A.tenantId, quote])
      }
      await tx.query(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES ($1::uuid, $2::uuid, 'USD', 1000,
                 '[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":300},{"seq":2,"kind":"BALANCE","label":"Balance","amount_minor":700}]', $3::uuid)`,
        [A.tenantId, SPLIT, A.userId],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue(A)
    getDb.mockReset().mockResolvedValue(db)
  })

  it('lists the stored plan size per quote, to its own tenant only', async () => {
    const counts = Object.fromEntries((await listMerchantQuotesAndPayments(db, A as never)).quotes.map((q) => [q.id, q.milestoneCount]))
    expect(counts).toEqual({ [PLAIN]: 1, [SPLIT]: 2 })
    expect((await listMerchantQuotesAndPayments(db, B as never)).quotes).toEqual([])
  })

  it('answers 400 for a milestone the quote does not have and stores nothing', async () => {
    expect((await post(PLAIN, 2, 'mile-plain-000002')).status).toBe(400)
    expect((await post(SPLIT, 3, 'mile-split-000003')).status).toBe(400)
    expect((await post(SPLIT, 2, 'mile-split-000002')).status).toBe(201)
    await fx.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const plans = await fx.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM payment_plan WHERE quote_id = '${PLAIN}'`)
    await fx.admin.exec('COMMIT;')
    expect(plans.rows[0]?.n).toBe(0)

    currentSession.mockResolvedValue(B)
    expect((await post(SPLIT, 1, 'mile-other-000001')).status).toBe(404)
  })
})
