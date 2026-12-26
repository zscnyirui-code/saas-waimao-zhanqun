// I4-02 / I4-03: the filter form on /wallet-metering searches every stored wallet, ledger entry and supplier day,
// not only the newest hundred of each. Real route handler, migrations and `ops` database entry.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET } from '../src/app/api/ops/wallet-metering/route'
import { toShortEntityRef } from '../src/app/wallet-metering/wallet-metering-model'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = randomBytes(32).toString('hex')
const uid = (n: number) => `0f780000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OLD_TENANT = uid(1)
const BUSY_TENANT = uid(2)
const STAFF = uid(21)
const QA_REVIEWER = uid(23)
const QA_SESSION = uid(55)
const OCTOBER_ENTRY = uid(801)
const NOVEMBER_ENTRY = uid(802)

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))

interface Snapshot {
  tenants: { tenantId: string; tenantName: string }[]
  ledgerEntries: { entryId: string; tenantName: string }[]
  reconciliationItems: { billingDate: string }[]
}

describe('wallet metering filters reach rows older than the newest hundred', () => {
  let tdb: TestDb

  const signIn = async (qa: boolean) => {
    const now = Math.floor(Date.now() / 1000)
    jar.set(
      OPS_SESSION_COOKIE,
      await signOpsSession(
        qa
          ? {
              staffId: QA_REVIEWER,
              email: 'qa@platform.test',
              role: 'REVIEWER',
              mfaVerified: true,
              iat: now,
              exp: now + 600,
              sessionId: QA_SESSION,
              staffRole: 'REVIEWER',
              qaTenantIds: [BUSY_TENANT],
            }
          : { staffId: STAFF, email: 'ops1@platform.test', role: 'OPERATIONS', mfaVerified: true, iat: now, exp: now + 3600 },
        SECRET,
      ),
    )
  }
  const read = async (query: Record<string, string>): Promise<Snapshot> => {
    const res = await GET(new Request(`https://ops.example.test/api/ops/wallet-metering?${new URLSearchParams(query)}`))
    expect(res.status).toBe(200)
    return (await res.json()) as Snapshot
  }

  beforeAll(async () => {
    vi.stubEnv('OPS_SESSION_SECRET', SECRET)
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa@platform.test')
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-wallet-gate-2026')
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', BUSY_TENANT)
    tdb = await createTestDb()
    getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
    // The ledger's numbering trigger stamps now(); it is off only while this fixture writes entries from earlier months.
    await tdb.admin.exec(`
      BEGIN;
      ALTER TABLE wallet_ledger DISABLE TRIGGER wallet_ledger_number;
      ALTER TABLE wallet_ledger DISABLE TRIGGER wallet_ledger_apply;
      SET LOCAL ROLE app_platform;
      SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed wallet search fixtures', true);
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, created_at) VALUES
        ('${OLD_TENANT}', 'zephyr-pumps', 'Zephyr Pumps Sdn Bhd', 'Zephyr Pumps', 'MY', 'machinery', '1.0', 'ACTIVE', '2026-01-05T00:00:00Z'),
        ('${BUSY_TENANT}', 'busy-lighting', 'Busy Lighting Co', 'Busy Lighting', 'MY', 'lighting', '1.0', 'ACTIVE', '2026-12-20T00:00:00Z');
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, created_at)
        SELECT ('0f780000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 'filler-' || n, 'Filler ' || n, 'Filler ' || n, 'MY', 'lighting', '1.0', 'ACTIVE',
               '2026-06-01T00:00:00Z'::timestamptz + n * interval '1 hour'
          FROM generate_series(1, 110) n;
      INSERT INTO wallet (tenant_id, currency) SELECT id, 'USD' FROM tenant WHERE id::text LIKE '0f780000-%';
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF}', 'ops1@platform.test', 'Ops One', now()), ('${QA_REVIEWER}', 'qa@platform.test', 'QA Reviewer', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'OPERATIONS'), ('${QA_REVIEWER}', 'REVIEWER');
      INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
        VALUES ('${QA_SESSION}', '${QA_REVIEWER}', 'OPS', decode(repeat('ab', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes');
      -- 31 October 17:00 UTC is already 1 November in Malaysia, the page's calendar
      INSERT INTO wallet_ledger (id, tenant_id, currency, seq, kind, amount_micros, balance_after_micros, idempotency_key, reason, staff_id, created_at) VALUES
        ('${OCTOBER_ENTRY}', '${OLD_TENANT}', 'USD', 1, 'ADJUSTMENT', 5000000, 5000000, 'old-1', 'October goodwill', '${STAFF}', '2026-10-05T03:00:00Z'),
        ('${NOVEMBER_ENTRY}', '${OLD_TENANT}', 'USD', 2, 'ADJUSTMENT', 6000000, 11000000, 'old-2', 'Month end correction', '${STAFF}', '2026-10-31T17:00:00Z');
      INSERT INTO wallet_ledger (tenant_id, currency, seq, kind, amount_micros, balance_after_micros, idempotency_key, reason, staff_id, created_at)
        SELECT '${BUSY_TENANT}', 'USD', n, 'ADJUSTMENT', 1000000, n * 1000000, 'busy-' || n, 'Daily adjustment', '${STAFF}', '2026-12-01T00:00:00Z'::timestamptz + n * interval '1 hour'
          FROM generate_series(1, 120) n;
      INSERT INTO provider_usage_daily (day, provider, model, input_tokens, cost_micros, report_ref)
        SELECT '2026-08-01'::date + n, 'vendor-x', 'model-x', 10, 1000, 'rep-' || n FROM generate_series(1, 110) n;
      INSERT INTO provider_usage_daily (day, provider, model, input_tokens, cost_micros, report_ref) VALUES ('2026-06-15', 'vendor-x', 'model-x', 10, 1000, 'rep-june');
      RESET ROLE;
      ALTER TABLE wallet_ledger ENABLE TRIGGER wallet_ledger_number;
      ALTER TABLE wallet_ledger ENABLE TRIGGER wallet_ledger_apply;
      COMMIT;`)
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('finds an early customer by name, with its wallet and its entries', async () => {
    await signIn(false)
    const found = await read({ periodMonth: 'ALL', keyword: 'zephyr' })
    expect(found.tenants.map((t) => t.tenantId)).toEqual([OLD_TENANT])
    expect(found.ledgerEntries.map((e) => e.entryId)).toEqual([NOVEMBER_ENTRY, OCTOBER_ENTRY])
  })

  it('finds an old entry by its reason and treats wildcard characters as plain text', async () => {
    await signIn(false)
    expect((await read({ keyword: 'october goodwill' })).ledgerEntries.map((e) => e.entryId)).toEqual([OCTOBER_ENTRY])
    const percent = await read({ keyword: '%' })
    expect([percent.tenants, percent.ledgerEntries]).toEqual([[], []])
  })

  it('shows the entries of an earlier month by the Malaysian calendar', async () => {
    await signIn(false)
    expect((await read({ periodMonth: '2026-10', keyword: '' })).ledgerEntries.map((e) => e.entryId)).toEqual([OCTOBER_ENTRY])
    expect((await read({ periodMonth: '2026-11', keyword: '' })).ledgerEntries.map((e) => e.entryId)).toEqual([NOVEMBER_ENTRY])
  })

  it('shows the supplier comparison of an earlier month', async () => {
    await signIn(false)
    expect((await read({ periodMonth: '2026-06', keyword: '' })).reconciliationItems.map((r) => r.billingDate)).toEqual(['2026-06-15'])
  })

  it('never widens a tenant-restricted session through the search', async () => {
    await signIn(true)
    const outside = await read({ keyword: 'zephyr' })
    expect([outside.tenants, outside.ledgerEntries]).toEqual([[], []])
    const own = await read({ keyword: 'busy lighting' })
    expect(own.tenants.map((t) => t.tenantId)).toEqual([BUSY_TENANT])
    expect(new Set(own.ledgerEntries.map((e) => e.tenantName))).toEqual(new Set(['Busy Lighting']))
  })
})

// A short reference is worked out from the id, so this search has to walk the ledger. It walks it once.
describe('wallet metering search by short reference over a long ledger', () => {
  const ACME = uid(3)
  const BIG = uid(4)
  const RESTRICTED_SESSION = uid(56)
  let tdb: TestDb
  let rowsRead = 0
  const statements: string[] = []

  const read = async (query: Record<string, string>): Promise<Snapshot> => {
    statements.length = 0
    rowsRead = 0
    const res = await GET(new Request(`https://ops.example.test/api/ops/wallet-metering?${new URLSearchParams(query)}`))
    expect(res.status).toBe(200)
    return (await res.json()) as Snapshot
  }
  const signIn = async (restrictedTo?: string) => {
    const now = Math.floor(Date.now() / 1000)
    const base = { mfaVerified: true as const, iat: now, exp: now + 600 }
    jar.set(
      OPS_SESSION_COOKIE,
      await signOpsSession(
        restrictedTo
          ? {
              ...base,
              staffId: QA_REVIEWER,
              email: 'qa@platform.test',
              role: 'REVIEWER',
              sessionId: RESTRICTED_SESSION,
              staffRole: 'REVIEWER',
              qaTenantIds: [restrictedTo],
            }
          : { ...base, staffId: STAFF, email: 'ops1@platform.test', role: 'OPERATIONS' },
        SECRET,
      ),
    )
  }
  const platform = (text: string) =>
    tdb.admin.exec(`
      BEGIN;
      ALTER TABLE wallet_ledger DISABLE TRIGGER wallet_ledger_number;
      ALTER TABLE wallet_ledger DISABLE TRIGGER wallet_ledger_apply;
      SET LOCAL ROLE app_platform;
      SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed wallet search fixtures', true);
      ${text}
      RESET ROLE;
      ALTER TABLE wallet_ledger ENABLE TRIGGER wallet_ledger_number;
      ALTER TABLE wallet_ledger ENABLE TRIGGER wallet_ledger_apply;
      COMMIT;`)
  /** Runs of 400 entries share one instant, and the instants are microseconds apart: finer than a JavaScript date */
  const entries = (tenant: string, from: number, to: number, start: string) =>
    platform(`INSERT INTO wallet_ledger (tenant_id, currency, seq, kind, amount_micros, balance_after_micros, idempotency_key, reason, staff_id, created_at)
      SELECT '${tenant}', 'USD', n, 'ADJUSTMENT', 1000000, n::bigint * 1000000, 'long-' || n, 'Routine', '${STAFF}', '${start}'::timestamptz + (n / 400) * interval '7 microseconds'
        FROM generate_series(${from}, ${to}) n;`)
  /** The answer worked out here from every stored id, newest first, as the page lists them */
  const expected = async (keyword: string, tenants: string[]): Promise<string[]> => {
    const stored = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ id: string }>('SELECT id::text AS id FROM wallet_ledger WHERE tenant_id = ANY($1::uuid[]) ORDER BY created_at DESC, seq DESC', [
          tenants,
        ])
      ).rows
    })
    return stored
      .map((row) => row.id)
      .filter((entry) => toShortEntityRef(entry, 'LDG').toLowerCase().includes(keyword))
      .slice(0, 100)
  }
  const ids = (found: Snapshot) => found.ledgerEntries.map((e) => e.entryId)
  const stored = async (tenant: string, seq: number): Promise<string> => {
    const [row] = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ id: string }>('SELECT id::text AS id FROM wallet_ledger WHERE tenant_id = $1 AND seq = $2', [tenant, seq])).rows
    })
    if (!row) throw new Error(`the fixture has no entry ${seq} for ${tenant}`)
    return row.id
  }
  const ref = (entry: string) => toShortEntityRef(entry, 'LDG').toLowerCase()

  beforeAll(async () => {
    vi.stubEnv('OPS_SESSION_SECRET', SECRET)
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
    vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa@platform.test')
    vi.stubEnv('ACCESS_GATE_PASSWORD', 'qa-wallet-gate-2026')
    vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', ACME)
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'ops')
    getOpsDbMock.mockResolvedValue({
      ...db,
      asPlatform: ((ctx, fn) =>
        db.asPlatform(ctx, (tx) =>
          fn({
            ...tx,
            query: (async (text: string, params?: unknown[]) => {
              statements.push(text)
              const res = await tx.query(text, params)
              rowsRead += res.rows.length
              return res
            }) as typeof tx.query,
          }),
        )) as typeof db.asPlatform,
    })
    await platform(`
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, created_at) VALUES
        ('${ACME}', 'acme-fasteners', 'Acme Fasteners Sdn Bhd', 'Acme Fasteners', 'MY', 'machinery', '1.0', 'ACTIVE', '2026-01-05T00:00:00Z'),
        ('${BIG}', 'big-lighting', 'Big Lighting Co', 'Big Lighting', 'MY', 'lighting', '1.0', 'ACTIVE', '2026-02-05T00:00:00Z');
      INSERT INTO wallet (tenant_id, currency) VALUES ('${ACME}', 'USD'), ('${BIG}', 'USD');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF}', 'ops1@platform.test', 'Ops One', now()), ('${QA_REVIEWER}', 'qa@platform.test', 'QA Reviewer', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'OPERATIONS'), ('${QA_REVIEWER}', 'REVIEWER');
      INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
        VALUES ('${RESTRICTED_SESSION}', '${QA_REVIEWER}', 'OPS', decode(repeat('cd', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '10 minutes', now() + interval '14 minutes');`)
    // Acme's entries are the oldest, on the last page of the walk
    await entries(ACME, 1, 1200, '2026-03-01T00:00:00Z')
    await entries(BIG, 1, 1300, '2026-04-01T00:00:00Z')
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('walks the ledger once, in pages, without skipping over rows it already read', async () => {
    await signIn()
    const oldest = await stored(ACME, 1)
    const walk = async () => ({ found: ids(await read({ keyword: ref(oldest) })), statements: [...statements], rowsRead })
    const short = await walk()
    await entries(BIG, 1301, 5800, '2026-04-02T00:00:00Z')
    const long = await walk()

    for (const { found, statements: sent } of [short, long]) {
      expect(found).toEqual([oldest])
      expect(sent.filter((text) => /\boffset\b/i.test(text))).toEqual([])
    }
    // 2,500 and then 7,000 entries: each is read once; the rest is the page itself
    expect(short.rowsRead).toBeLessThanOrEqual(2_500 + 150)
    expect(long.rowsRead).toBeLessThanOrEqual(7_000 + 150)
    expect(short.statements.length).toBeLessThanOrEqual(25)
    // 4,500 more entries may cost some more pages (of 500 or larger), not a multiple of the earlier work
    expect(long.statements.length - short.statements.length).toBeLessThanOrEqual(10)
  }, 60_000)

  it('lists the same entries as before for whole and partial references, newest first and at most 100', async () => {
    await signIn()
    // Both sides of where pages of 1,000 (and of 500) end, inside runs of entries that share one instant
    for (const [tenant, seq] of [
      [BIG, 5800],
      [BIG, 4801],
      [BIG, 4800],
      [BIG, 5301],
      [BIG, 5300],
      [ACME, 1001],
      [ACME, 1000],
      [ACME, 400],
      [ACME, 399],
    ] as const) {
      const entry = await stored(tenant, seq)
      expect(ids(await read({ keyword: ref(entry) })), `${tenant} ${seq}`).toEqual(await expected(ref(entry), [ACME, BIG]))
    }
    for (const keyword of ['ldg-', 'ldg-1', '7', 'zz']) {
      const want = await expected(keyword, [ACME, BIG])
      expect(want.length, keyword).toBeGreaterThan(0)
      expect(ids(await read({ keyword })), keyword).toEqual(want)
    }
  }, 120_000)

  it('keeps a restricted login to its own customer, also by reference', async () => {
    await signIn(ACME)
    const [own, foreign] = [await stored(ACME, 2), await stored(BIG, 2)]
    expect(ids(await read({ keyword: ref(own) }))).toEqual([own])
    expect(statements.filter((text) => /\boffset\b/i.test(text))).toEqual([])
    // Another customer's entries are not even read
    expect(rowsRead).toBeLessThanOrEqual(1_200 + 150)
    expect(ids(await read({ keyword: ref(foreign) }))).toEqual(await expected(ref(foreign), [ACME]))
    expect(ids(await read({ keyword: 'ldg-1' }))).toEqual(await expected('ldg-1', [ACME]))
    expect((await read({ keyword: toShortEntityRef(BIG, 'TNT') })).tenants).toEqual([])
  }, 60_000)

  it('still finds a customer by an ordinary word and by its own reference', async () => {
    await signIn()
    for (const keyword of ['acme', 'ACME', toShortEntityRef(ACME, 'TNT')]) {
      const found = await read({ keyword })
      expect(
        found.tenants.map((t) => t.tenantId),
        keyword,
      ).toEqual([ACME])
      expect(found.ledgerEntries.length, keyword).toBe(100)
      expect(statements.filter((text) => /\boffset\b/i.test(text))).toEqual([])
    }
  }, 60_000)
})
