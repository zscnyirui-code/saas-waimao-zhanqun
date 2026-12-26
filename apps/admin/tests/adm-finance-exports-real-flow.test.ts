// ADM-FINANCE-EXPORTS-REAL: the statement export on /finance/reconciliation-exports against stored ledger rows: zero- and
// three-decimal currencies, more rows than the on-screen preview, owner and finance only, one workspace only.
import { WALLET_CURRENCIES } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as exportStatement } from '@/app/api/finance/settlements/exports/route'
import { SUPPORTED_FILTER_CURRENCIES } from '@/app/finance/reconciliation-exports/recon-exports-model'
import { CURRENCY_OPTIONS } from '@/components/desktop/quote-price-guard'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (kind: string, n: number) => `${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = id('4a', 1)
const TENANT_B = id('4b', 1)
const PSP_A = id('4a', 21)
const ROLES = ['OWNER', 'FINANCE', 'ADMIN', 'SALES', 'EDITOR', 'VIEWER'] as const
const userA = (role: (typeof ROLES)[number]) => ({ tenantId: TENANT_A, userId: id('4a', 100 + ROLES.indexOf(role)) })
const OWNER_B = { tenantId: TENANT_B, userId: id('4b', 100) }
const DAYS = 25

async function run(who: { tenantId: string; userId: string }, currency: string) {
  ctx.session = who
  return exportStatement(
    new Request(`${ORIGIN}/api/finance/settlements/exports`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ periodType: 'daily', currency, billingPeriod: '2026-10' }),
    }),
  )
}

const rows = async (res: Response) => {
  expect(res.status).toBe(201)
  const body = (await res.json()) as { rowCount: number; csv: string }
  return { rowCount: body.rowCount, lines: body.csv.split('\n').slice(1) }
}

describe('statement export against stored ledger rows', () => {
  let fixture: TestDb
  let db: Db

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'finx-a', 'Finx A Ltd.', 'Finx A', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'finx-b', 'Finx B Ltd.', 'Finx B', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ${ROLES.map((r) => `('${userA(r).userId}', '${r.toLowerCase()}@finx-a.invalid', '${r}')`).join(',')},
        ('${OWNER_B.userId}', 'owner@finx-b.invalid', 'Owner B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ${ROLES.map((r) => `('${TENANT_A}', '${userA(r).userId}', '${r}', 'ACTIVE')`).join(',')},
        ('${TENANT_B}', '${OWNER_B.userId}', 'OWNER', 'ACTIVE');
      SET ROLE app_user;
      SET app.tenant_id = '${TENANT_A}';
      SET app.user_id = '${userA('OWNER').userId}';
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${PSP_A}', '${TENANT_A}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${userA('OWNER').userId}');
      SET ROLE app_platform;
      INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, currency, gross_minor, fee_minor, source, occurred_at)
        SELECT '${TENANT_A}', '${PSP_A}', 'AIRWALLEX', 'ADJUSTMENT', 'PENDING', c.code || '-' || d, c.code, c.amount, 0, 'WEBHOOK',
               timestamptz '2026-10-01T12:00:00Z' + (d - 1) * interval '1 day'
          FROM (VALUES ('JPY', 1234567), ('VND', 25000000), ('KWD', 1005)) AS c(code, amount), generate_series(1, ${DAYS}) AS d;
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fixture?.close()
  })

  it.each([
    ['JPY', 'JPY 1234567'],
    ['VND', 'VND 25000000'],
    ['KWD', 'KWD 1.005'],
  ])('exports every %s day with the stored amount', async (currency, amount) => {
    for (const role of ['OWNER', 'FINANCE'] as const) {
      const out = await rows(await run(userA(role), currency))
      expect(out.rowCount).toBe(DAYS)
      expect(out.lines).toHaveLength(DAYS)
      for (const line of out.lines) expect(line.split(',')[4]).toBe(amount)
    }
  })

  it('offers every quote-form and wallet currency in the statement filter', () => {
    expect(SUPPORTED_FILTER_CURRENCIES).toEqual(expect.arrayContaining([...CURRENCY_OPTIONS, ...WALLET_CURRENCIES]))
    expect(new Set(SUPPORTED_FILTER_CURRENCIES).size).toBe(SUPPORTED_FILTER_CURRENCIES.length)
  })

  it('refuses every other role', async () => {
    for (const role of ['ADMIN', 'SALES', 'EDITOR', 'VIEWER'] as const) expect((await run(userA(role), 'ALL')).status).toBe(403)
  })

  it('gives a second workspace none of the rows', async () => {
    expect(await rows(await run(OWNER_B, 'ALL'))).toMatchObject({ rowCount: 0, lines: [] })
  })
})
