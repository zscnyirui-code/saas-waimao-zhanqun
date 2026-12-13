// E1-02: check SAMPLE drafts through the production member transaction and the 0610 line triggers.
// Offline database only. No issuance, buyer link, invoice, payment setup or provider.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Db, Tx } from '../src/client.ts'
import { createEntryDb } from '../src/connect.ts'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

let fixture: TestDb
let admin: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  admin = createEntryDb(fixture.appDriver, 'admin')
})

afterAll(async () => {
  await fixture?.close()
})

async function createSample(currency: 'USD' | 'EUR', freight: number) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const quoteId = randomUUID()
  const member = { tenantId, userId, actor: 'MEMBER' } as const
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${tenantId}','${tenantId}','Synthetic company','样品测试','VN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','${userId}@example.test','Sales');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','SALES');`)

  const addFreight = (tx: Tx, price: number) =>
    tx.query(
      `INSERT INTO quote_line(tenant_id,quote_id,position,kind,description,quantity,unit_price_minor,price_source)
       VALUES ($1,$2,1,'SHIPPING','Freight',1,$3,'MANUAL')`,
      [tenantId, quoteId, price],
    )
  await admin.asTenant(member, async (tx) => {
    await tx.query("INSERT INTO quote(id,tenant_id,kind,currency,created_by) VALUES ($1,$2,'SAMPLE',$3,$4)", [quoteId, tenantId, currency, userId])
    await tx.query(
      `INSERT INTO quote_line(tenant_id,quote_id,position,kind,description,quantity,unit_price_minor,price_source)
       VALUES ($1,$2,0,'ITEM','Lamp sample',2,375,'MANUAL')`,
      [tenantId, quoteId],
    )
    await addFreight(tx, freight)
  })

  // Read line amounts and the persisted header independently. Never calculate a replacement for total_minor in the query.
  async function check(tx: Tx, expectedFreight: number | null, total: number) {
    const keys = [tenantId, quoteId]
    const header = await tx.query(
      `SELECT kind,currency,total_minor,status,created_by,approved_by,number,number_seq,number_year,sent_at
         FROM quote WHERE tenant_id=$1 AND id=$2`,
      keys,
    )
    expect(header.rows).toStrictEqual([
      {
        kind: 'SAMPLE',
        currency,
        total_minor: total,
        status: 'DRAFT',
        created_by: userId,
        approved_by: null,
        number: null,
        number_seq: null,
        number_year: null,
        sent_at: null,
      },
    ])
    const lines = await tx.query(`SELECT kind,unit_price_minor,amount_minor FROM quote_line WHERE tenant_id=$1 AND quote_id=$2 ORDER BY position`, keys)
    expect(lines.rows).toStrictEqual([
      { kind: 'ITEM', unit_price_minor: 375, amount_minor: 750 },
      ...(expectedFreight === null ? [] : [{ kind: 'SHIPPING', unit_price_minor: expectedFreight, amount_minor: expectedFreight }]),
    ])
  }
  return {
    read: (price: number | null, total: number) => admin.asTenant({ ...member, readOnly: true }, (tx) => check(tx, price, total)),
    reprice: (price: number, beforeCommit?: (tx: Tx) => Promise<void>) =>
      admin.asTenant(member, async (tx) => {
        const change = await tx.query("UPDATE quote_line SET unit_price_minor=$3 WHERE tenant_id=$1 AND quote_id=$2 AND kind='SHIPPING'", [
          tenantId,
          quoteId,
          price,
        ])
        expect(change.rowCount).toBe(1)
        await beforeCommit?.(tx)
      }),
    check,
    remove: () =>
      admin.asTenant(member, (tx) => tx.query("DELETE FROM quote_line WHERE tenant_id=$1 AND quote_id=$2 AND kind='SHIPPING'", [tenantId, quoteId])),
    add: (price: number) => admin.asTenant(member, (tx) => addFreight(tx, price)),
  }
}

it('a freight edit rolls back with its draft total, then commits once without changing the other tenant', async () => {
  const a = await createSample('USD', 450)
  const b = await createSample('EUR', 250)
  await a.read(450, 1200)
  await b.read(250, 1000)
  const interrupted = new Error('Synthetic interruption before commit')
  await expect(
    a.reprice(825, async (tx) => {
      await a.check(tx, 825, 1575)
      throw interrupted
    }),
  ).rejects.toBe(interrupted)
  await a.read(450, 1200)
  await b.read(250, 1000)
  await a.reprice(825)
  await a.read(825, 1575)
  await b.read(250, 1000)
})

it('removing and replacing freight counts only the current line and distinguishes free shipping from no shipping line', async () => {
  const a = await createSample('USD', 450)
  const b = await createSample('EUR', 250)
  await a.read(450, 1200)
  await b.read(250, 1000)
  await a.remove()
  await a.read(null, 750)
  await a.add(275)
  await a.read(275, 1025)
  await a.reprice(0)
  await a.read(0, 750)
  await b.read(250, 1000)
})
