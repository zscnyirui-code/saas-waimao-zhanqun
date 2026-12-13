import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

// Use the externally consumable package subpath, not the SQL implementation or an in-memory stand-in.
const entry = '@platform/db-repositories/inquiry-retention-preview'
async function preview(db: Db, input: { tenantId: string; asOfDate: string; limit?: number }) {
  const service = await import(/* @vite-ignore */ entry)
  return service.previewInquiryRetentionInDb(db, input)
}
const id = (n: number) => `bbbbbbbb-2222-4222-8222-${String(n).padStart(12, '0')}`

describe('D2-11 | dry-run retention, persisted data only', () => {
  let t: TestDb
  const a = randomUUID(),
    b = randomUUID(),
    large = randomUUID()
  beforeAll(async () => {
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0610' }) })
    // Synthetic data, never live contacts. Use the platform fixture role to set persisted policy dates explicitly.
    await t.admin.execInTransaction(`
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${a}','${a}','Fixture A','测试甲','VN','lighting','1.0'), ('${b}','${b}','Fixture B','测试乙','VN','lighting','1.0'),
             ('${large}','${large}','Fixture batch','批量测试','VN','lighting','1.0');
      INSERT INTO inquiry(id,tenant_id,channel,message,buyer_email,status,is_test,pii_purge_after) VALUES
        ('${id(7)}','${a}','MANUAL','private fixture','fake@example.test','WON',false,'2028-02-29'),
        ('${id(6)}','${a}','MANUAL','test fixture',NULL,'NEW',true,'2028-02-29'),
        ('${id(8)}','${a}','MANUAL','earlier cutoff',NULL,'SPAM',false,'2028-02-28'),
        ('${id(9)}','${a}','MANUAL','not yet due',NULL,'NEW',false,'2028-03-01'),
        ('${id(10)}','${a}','MANUAL','linked draft quote',NULL,'NEW',false,'2028-01-01'),
        ('${id(11)}','${b}','MANUAL','other tenant row',NULL,'NEW',false,'2028-01-01');
      INSERT INTO quote(tenant_id,kind,currency,inquiry_id) VALUES ('${a}','QUOTE','USD','${id(10)}');
      INSERT INTO inquiry(tenant_id,channel,message,pii_purge_after) SELECT '${large}', 'MANUAL', 'batch fixture', '2028-02-29'::date FROM generate_series(1,201);`)
  }, 150000)
  afterAll(async () => {
    if (t) await t.close()
  }, 30000)

  async function snapshot(tenantId: string) {
    return t.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const rec = await tx.query('SELECT id::text, message, buyer_email, status, pii_purge_after::text FROM inquiry ORDER BY id')
      const extras = await tx.query(
        'SELECT (SELECT count(*) FROM inquiry_event)::int AS events, (SELECT count(*) FROM audit_log)::int AS audit, (SELECT count(*) FROM quote)::int AS quotes',
      )
      return [rec.rows, extras.rows]
    })
  }
  it('uses stored inclusive cutoff, respects quote and tenant boundaries, and returns only id/date without modifying persisted rows', async () => {
    const oldA = await snapshot(a),
      oldB = await snapshot(b)
    const rows = [
      { inquiryId: id(8), purgeAfter: '2028-02-28' },
      { inquiryId: id(6), purgeAfter: '2028-02-29' },
      { inquiryId: id(7), purgeAfter: '2028-02-29' },
    ]
    expect(await preview(t.db, { tenantId: a, asOfDate: '2028-02-29' })).toStrictEqual(rows)
    expect(await preview(t.db, { tenantId: a, asOfDate: '2028-02-29', limit: 2 })).toStrictEqual(rows.slice(0, 2))
    expect(await preview(t.db, { tenantId: b, asOfDate: '2028-02-29' })).toStrictEqual([{ inquiryId: id(11), purgeAfter: '2028-01-01' }])
    expect(await snapshot(a)).toStrictEqual(oldA)
    expect(await snapshot(b)).toStrictEqual(oldB)
  })
  it('caps default candidates at 100 and permits the explicit maximum 200', async () => {
    const range = { tenantId: large, asOfDate: '2028-02-29' }
    const limited = await preview(t.db, range)
    const broad = await preview(t.db, { ...range, limit: 200 })
    expect(limited).toHaveLength(100)
    expect(broad).toHaveLength(200)
    expect(limited).toEqual(broad.slice(0, 100))
  })
  it('rejects invalid calendar dates and invalid limits rather than returning a misleading preview', async () => {
    // Establish a functioning entry point so an absent module cannot masquerade as successful validation.
    expect(await preview(t.db, { tenantId: a, asOfDate: '2028-02-28', limit: 1 })).toEqual([{ inquiryId: id(8), purgeAfter: '2028-02-28' }])
    for (const badDate of ['2027-02-29', '2028-02-30', '2028-13-01', '2028-2-1', '2028-02-29T00:00:00Z']) {
      await expect(preview(t.db, { tenantId: a, asOfDate: badDate })).rejects.toThrow()
    }
    for (const limit of [0, -1, 1.5, 201, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(preview(t.db, { tenantId: a, asOfDate: '2028-02-29', limit })).rejects.toThrow()
    }
  })
})
