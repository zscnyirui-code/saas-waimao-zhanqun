// E1-01/03/09. Exercise the SQL draft contract only: no RPC, numbering, approval or delivery.
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createEntryDb } from '../src/connect.ts'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb } from '../src/testing.ts'

it('rounds metre lines separately and preserves mixed units and packing when sales prices a pending set', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const quoteId = randomUUID()
    const member = { tenantId, userId, actor: 'MEMBER' } as const
    const db = createEntryDb(fixture.appDriver, 'admin')
    const keys = [tenantId, quoteId]
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','${tenantId}','Fixture Lighting','计量测试','VN','lighting','1.0');
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','${userId}@example.test','Sales');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','SALES');`)

    const notes = 'Keep the two lengths separate.\n配件与灯带同箱。'
    await db.asTenant(member, async (tx) => {
      await tx.query(
        `INSERT INTO quote(tenant_id,id,created_by,kind,locale,currency,packaging,container_loading,notes)
         VALUES ($1,$2,$3,'QUOTE','en','USD','Two labelled reels per carton','12 cartons per pallet',$4)`,
        [...keys, userId, notes],
      )
      // Save out of display order; the accessory has a quantity source but no price yet.
      await tx.query(
        `INSERT INTO quote_line(tenant_id,quote_id,position,description,quantity,unit,unit_price_minor,price_source,source_refs)
         VALUES ($1,$2,2,'Mounting kit',1,'sets',NULL,NULL,'{"quantity":{"from":"inquiry_item"}}'),
                ($1,$2,0,'Warm strip',2.500,'m',199,'MANUAL','{}'),
                ($1,$2,1,'Cool strip',1.500,'m',101,'MANUAL','{}')`,
        keys,
      )
    })

    // Each check opens a new transaction and reads the stored header and generated amounts independently.
    async function checkDraft(kitPrice: number | null, total: number) {
      await db.asTenant({ ...member, readOnly: true }, async (tx) => {
        const header = await tx.query(
          `SELECT kind,created_by,status,revision,revises_quote_id,number,number_year,number_seq,approved_by,sent_at,
                  locale,currency,packaging,container_loading,notes,total_minor
           FROM quote WHERE tenant_id=$1 AND id=$2`,
          keys,
        )
        expect(header.rows).toStrictEqual([
          {
            kind: 'QUOTE',
            created_by: userId,
            status: 'DRAFT',
            revision: 1,
            revises_quote_id: null,
            number: null,
            number_year: null,
            number_seq: null,
            approved_by: null,
            sent_at: null,
            locale: 'en',
            currency: 'USD',
            packaging: 'Two labelled reels per carton',
            container_loading: '12 cartons per pallet',
            notes,
            total_minor: total,
          },
        ])
        const lines = await tx.query(
          `SELECT position,description,quantity::text AS qty,unit,unit_price_minor,amount_minor,price_source,source_refs
           FROM quote_line WHERE tenant_id=$1 AND quote_id=$2 ORDER BY position`,
          keys,
        )
        expect(lines.rows).toStrictEqual([
          {
            position: 0,
            description: 'Warm strip',
            qty: '2.500',
            unit: 'm',
            unit_price_minor: 199,
            amount_minor: 498,
            price_source: 'MANUAL',
            source_refs: {},
          },
          {
            position: 1,
            description: 'Cool strip',
            qty: '1.500',
            unit: 'm',
            unit_price_minor: 101,
            amount_minor: 152,
            price_source: 'MANUAL',
            source_refs: {},
          },
          {
            position: 2,
            description: 'Mounting kit',
            qty: '1.000',
            unit: 'sets',
            unit_price_minor: kitPrice,
            amount_minor: kitPrice,
            price_source: kitPrice === null ? null : 'MANUAL',
            source_refs: { quantity: { from: 'inquiry_item' } },
          },
        ])
        const issued = await tx.query('SELECT revision FROM quote_version WHERE tenant_id=$1 AND quote_id=$2', keys)
        expect(issued.rows).toStrictEqual([])
      })
    }

    // 497.5 + 151.5 would be 649 if rounded only after summing.
    await checkDraft(null, 650)
    await db.asTenant(member, async (tx) => {
      const update = await tx.query(
        `UPDATE quote_line SET unit_price_minor=85,price_source='MANUAL'
         WHERE tenant_id=$1 AND quote_id=$2 AND position=2 AND unit_price_minor IS NULL`,
        keys,
      )
      expect(update.rowCount).toBe(1)
    })
    await checkDraft(85, 735)
  } finally {
    await fixture.close()
  }
})
