// A VND dispute is shown to staff as stored: no decimals, not 100 times smaller, not relabelled USD.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { formatMinorCurrencyAmount } from '../src/app/chargeback-cases/chargeback-case-model'
import { readOpsSectionFigures } from '../src/server/ops-section-figures'

vi.mock('@/server/db', () => ({ getOpsDb: vi.fn(), hasConfiguredOpsDatabase: () => true }))

const admin = '0a900000-0000-4000-8000-000000000001'
const system = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `0a900000-0000-4000-8000-0000000000${n}`
let fx: TestDb

beforeAll(async () => {
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: system, reason: 'seed disputes' }, async (tx) => {
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'admin@dsp.example', 'Admin')`, [admin])
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [admin])
  })
  // Only the figures query is under test: the payment chain behind a dispute is skipped
  await fx.admin.exec(`ALTER TABLE dispute DISABLE TRIGGER USER; ALTER TABLE dispute NO FORCE ROW LEVEL SECURITY;
    DO $$ DECLARE c text; BEGIN
      FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'dispute'::regclass AND contype = 'f' AND confrelid <> 'tenant'::regclass
      LOOP EXECUTE format('ALTER TABLE dispute DROP CONSTRAINT %I', c); END LOOP; END $$`)
  for (const [n, currency] of [
    [1, 'VND'],
    [2, 'USD'],
  ] as const) {
    await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: system, reason: 'seed tenant' }, (tx) =>
      tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
        [id(30 + n), `dsp-${n}`],
      ),
    )
    await fx.admin.exec(
      `INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
       VALUES ('${id(10 + n)}', '${id(30 + n)}', '${id(20 + n)}', 'AIRWALLEX', 'dp_${n}', '${currency}', 2500000, now())`,
    )
  }
}, 180_000)
afterAll(async () => {
  await fx?.close()
})

describe('zero-decimal dispute amounts', () => {
  it('queue figures keep each currency own scale', async () => {
    const figures = await readOpsSectionFigures(createEntryDb(fx.appDriver, 'ops'), admin, 'kyb')
    const text = JSON.stringify(figures)
    expect(text).toContain('VND 2500000')
    expect(text).not.toContain('VND 25000.00')
    expect(text).toContain('USD 25000.00')
  })

  it('chargeback cases format VND without decimals', () => {
    expect(formatMinorCurrencyAmount(2500000n, 'VND')).toBe('VND 2,500,000')
    expect(formatMinorCurrencyAmount(2500000n, 'USD')).toBe('USD 25,000.00')
  })
})
