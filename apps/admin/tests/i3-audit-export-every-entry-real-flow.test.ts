// I3-05: the audit CSV holds every stored entry of the chosen range, also in a workspace with more than 2,000 of them.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as exportAudit } from '@/app/api/audit/exports/route'
import { POST as exportFromMembersPage } from '@/app/api/settings/members-audit/audit-exports/route'
import { GET as membersAudit } from '@/app/api/settings/members-audit/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `a1305200-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const other = { tenantId: id(2), userId: id(21) }
const RELEASES = 2150

describe('audit CSV export of a workspace with more than 2,000 entries', () => {
  let tdb: TestDb
  const keys = new Map<string, string>()

  const nextCode = (who: typeof owner) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(keys.get(who.userId) ?? '', Date.now())
  }
  const send = (handler: (r: Request) => Promise<Response>, path: string, body: unknown) =>
    handler(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  const count = (csv: string, action: string) => csv.split('\n').filter((line) => line.split(',')[5] === action).length

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-audit-export-all-secret-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [who, slug] of [
        [owner, 'export-all-a'],
        [other, 'export-all-b'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE')",
          [who.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [who.userId, `${slug}@example.test`, slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [who.tenantId, who.userId])
      }
    })
    const write = (who: typeof owner, action: string, n: number) =>
      db.asTenant({ ...who, actor: 'MEMBER' }, (tx) =>
        tx.query("INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type) SELECT $1,'USER',$2,$3,'fixture' FROM generate_series(1,$4::int)", [
          who.tenantId,
          who.userId,
          action,
          n,
        ]),
      )
    // Separate transactions, so the role change is the oldest entry
    await write(owner, 'member.role_changed', 1)
    await write(owner, 'site.release_published', RELEASES)
    await write(other, 'quote.sent', 1)
    for (const who of [owner, other]) {
      const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId: who.userId, accountEmail: 'o@example.test', env: totpEnv() })
      keys.set(who.userId, base32Key)
      await confirmMerchantTotpFactorInDb(db, { userId: who.userId, code: nextCode(who), env: totpEnv() })
    }
  }, 180_000)

  afterAll(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('writes every entry once, down to the oldest, and records the true count', async () => {
    ctx.session = owner
    const res = await send(exportAudit, '/api/audit/exports', { format: 'csv', stepUpCode: nextCode(owner) })
    expect(res.status).toBe(201)
    const { csv, recordCount } = (await res.json()) as { csv: string; recordCount: number }
    expect(count(csv, 'site.release_published')).toBe(RELEASES)
    expect(count(csv, 'member.role_changed')).toBe(1)
    expect(recordCount).toBe(csv.split('\n').length - 1)
    expect(count(csv, 'quote.sent')).toBe(0)

    const logged = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ n: string }>("SELECT metadata->>'recordCount' AS n FROM audit_log WHERE tenant_id = $1 AND action = 'audit.exported'", [
          owner.tenantId,
        ])
      ).rows
    })
    expect(logged).toEqual([{ n: String(recordCount) }])
  }, 60_000)

  it('announces the same full number on the members page and exports it', async () => {
    ctx.session = owner
    const announced = ((await (await membersAudit()).json()) as { exportCounts: Record<string, number> }).exportCounts['7d']
    expect(announced).toBeGreaterThan(RELEASES)
    const res = await send(exportFromMembersPage, '/api/settings/members-audit/audit-exports', { timeRange: '7d', stepUpCode: nextCode(owner) })
    expect(res.status).toBe(201)
    expect(((await res.json()) as { recordCount: number }).recordCount).toBe(announced)
  }, 60_000)

  it('still gives another workspace only its own entries', async () => {
    ctx.session = other
    const res = await send(exportAudit, '/api/audit/exports', { format: 'csv', stepUpCode: nextCode(other) })
    const { csv } = (await res.json()) as { csv: string }
    expect([count(csv, 'quote.sent'), count(csv, 'site.release_published'), count(csv, 'member.role_changed')]).toEqual([1, 0, 0])
  }, 60_000)
})

// The export reads the log page by page. Entries written in one go share their time to the microsecond, so a page
// boundary inside such a run must neither repeat nor drop an entry.
describe('audit CSV export across page boundaries', () => {
  const a = { tenantId: id(3), userId: id(31) }
  const helper = { tenantId: a.tenantId, userId: id(32) }
  const TOTAL = 2500
  let tdb: TestDb
  let key = ''
  const statements: string[] = []

  /** The numbers of the written entries in the file, in file order; each entry carries its own in the summary */
  const exported = async (filters?: Record<string, string>): Promise<{ numbers: number[]; recordCount: number; lines: number }> => {
    vi.setSystemTime(Date.now() + 31_000)
    statements.length = 0
    ctx.session = a
    const res = await exportAudit(
      new Request(`${ORIGIN}/api/audit/exports`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'csv', stepUpCode: computeMerchantTotpCodeAt(key, Date.now()), ...(filters ? { filters } : {}) }),
      }),
    )
    expect(res.status).toBe(201)
    const { csv, recordCount } = (await res.json()) as { csv: string; recordCount: number }
    return { numbers: [...csv.matchAll(/entry (\d+)\./g)].map((m) => Number(m[1])), recordCount, lines: csv.split('\n').length - 1 }
  }
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const sorted = (numbers: number[]) => [...numbers].sort((x, y) => x - y)
  const expectKeyPaging = () => {
    expect(statements.some((text) => text.includes('audit_log'))).toBe(true)
    expect(statements.filter((text) => /\boffset\b/i.test(text))).toEqual([])
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-audit-export-all-secret-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue({
      ...db,
      asTenant: ((c, fn) =>
        db.asTenant(c, (tx) =>
          fn({
            ...tx,
            query: ((text: string, params?: unknown[]) => {
              statements.push(text)
              return tx.query(text, params)
            }) as typeof tx.query,
          }),
        )) as typeof db.asTenant,
    })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'export-pages','export-pages','export-pages','SG','lighting','1.0','ACTIVE')",
        [a.tenantId],
      )
      await tx.query(
        "INSERT INTO user_account(id,email,display_name) VALUES($1,'pages-owner@example.test','Pat Owner'),($2,'pages-helper@example.test','Robin Helper')",
        [a.userId, helper.userId],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE'),($1,$3,'EDITOR','ACTIVE')", [
        a.tenantId,
        a.userId,
        helper.userId,
      ])
    })
    // One statement, one time: 2,500 entries with equal timestamps, half of them quotes, a third by the helper
    await db.asTenant({ ...a, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,metadata)
         SELECT $1,'USER',CASE WHEN n % 3 = 0 THEN $3::uuid ELSE $2::uuid END,CASE WHEN n % 2 = 0 THEN 'quote.sent' ELSE 'site.release_published' END,'fixture',
                jsonb_build_object('summary','entry ' || n || '.')
           FROM generate_series(1,$4::int) n`,
        [a.tenantId, a.userId, helper.userId, TOTAL],
      ),
    )
    const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId: a.userId, accountEmail: 'o@example.test', env: totpEnv() })
    key = base32Key
    vi.setSystemTime(Date.now() + 31_000)
    await confirmMerchantTotpFactorInDb(db, { userId: a.userId, code: computeMerchantTotpCodeAt(key, Date.now()), env: totpEnv() })
  }, 180_000)

  afterAll(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('holds each of 2,500 entries with equal timestamps exactly once', async () => {
    const file = await exported()
    expect(sorted(file.numbers)).toEqual(range(1, TOTAL))
    expect(file.recordCount).toBe(file.lines)
    expectKeyPaging()
  }, 60_000)

  it('holds each matching entry exactly once with a category or a member filter', async () => {
    const quotes = await exported({ category: 'CATALOG_QUOTE' })
    expect(sorted(quotes.numbers)).toEqual(range(1, TOTAL).filter((n) => n % 2 === 0))
    expect(quotes.recordCount).toBe(TOTAL / 2)
    expectKeyPaging()
    const byHelper = await exported({ actor: 'robin' })
    expect(sorted(byHelper.numbers)).toEqual(range(1, TOTAL).filter((n) => n % 3 === 0))
    expectKeyPaging()
  }, 60_000)

  it('holds 5,000 matching entries exactly once, newest first, when their times differ by less than a millisecond', async () => {
    // The log stamps now() itself; that is off only while this fixture writes groups of 25 that are 3 microseconds apart
    await tdb.admin.exec(`
      BEGIN;
      ALTER TABLE audit_log DISABLE TRIGGER audit_log_context;
      SET LOCAL ROLE app_platform;
      INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,metadata,created_at)
        SELECT '${a.tenantId}','USER','${a.userId}','quote.sent','fixture',jsonb_build_object('summary','entry ' || n || '.'),
               '2026-01-05T08:00:00.0001Z'::timestamptz + ((n - 1) / 25) * interval '3 microseconds'
          FROM generate_series(${TOTAL + 1},${TOTAL * 2}) n;
      RESET ROLE;
      ALTER TABLE audit_log ENABLE TRIGGER audit_log_context;
      COMMIT;`)
    const file = await exported()
    expect(sorted(file.numbers)).toEqual(range(1, TOTAL * 2))
    // Each group is later than the one before, so the file runs from the newest group to the oldest
    const groups = file.numbers.filter((n) => n > TOTAL).map((n) => Math.floor((n - 1) / 25))
    expect(groups).toEqual([...groups].sort((x, y) => y - x))
    expectKeyPaging()
  }, 90_000)
})
