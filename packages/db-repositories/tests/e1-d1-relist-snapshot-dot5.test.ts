// E1-01/03 + D1-01/02. The member explicitly copies the two inquiry items into an
// unpriced draft. This tests foreign keys and retained snapshots, not automated prefill.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { readMerchantProductDetail } from '@platform/db-repositories/merchant-product-detail'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

it('keeps the original inquiry and draft snapshots when a replacement model reuses the old product slug', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const member = { tenantId, userId, actor: 'MEMBER' } as const
    await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','${tenantId}','Synthetic lighting','合成商户','VN','lighting','1.0');
      INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','${userId}@example.test','Fixture owner');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const catalog = createExtendedPgRepositories(admin)
    const save = (slug: string, modelNo: string, nameZh: string) =>
      catalog.upsertProductInDb({ tenantId, userId, slug, modelNo, nameZh, sku: 'fixture-' + modelNo, status: 'ACTIVE' })
    const panel = await save('desk-panel', 'P24', '旧款灯板')
    const mount = await save('desk-mount', 'M1', '桌面支架')
    const worker = createPgDatabaseRepositories(createEntryDb(fixture.appDriver, 'worker'))
    const { inquiry, deduplicated } = await worker.insertInquiryInDb({
      tenantId,
      channel: 'WEB_FORM',
      externalRef: 'panel-and-mount',
      buyerName: 'Fixture buyer',
      buyerEmail: 'sample@studio.example',
      buyerCountry: 'SG',
      message: 'Please include the original 24 W panels and desk mounts.',
    })
    expect(deduplicated).toBe(false)
    const panelItem = randomUUID()
    const mountItem = randomUUID()
    const draftId = randomUUID()
    const keys = [tenantId, inquiry.id]
    const draftKeys = [tenantId, draftId]
    // Fixture boundary: insertInquiryInDb creates the inquiry and links its contact.
    // The line selections and manual copy are separate, explicit member transactions.
    await admin.asTenant(member, async (tx) => {
      await tx.query(
        `INSERT INTO inquiry_item(tenant_id,inquiry_id,id,product_id,position,product_name,quantity,unit,attributes,note)
         VALUES ($1,$2,$3,$4,0,'Desk panel P24',24,'pcs','{"power":"24 W"}','Warm white'),
                ($1,$2,$5,$6,1,'Desk mount M1',2,'sets','{"finish":"matte"}','Black')`,
        [...keys, panelItem, panel.id, mountItem, mount.id],
      )
    })
    const contact = await admin.asTenant(member, async (tx) => {
      const header = await tx.query<{ contact_id: string | null }>(
        `INSERT INTO quote(tenant_id,id,kind,currency,created_by,inquiry_id,contact_id)
         SELECT tenant_id,$3,'QUOTE','USD',$4,id,contact_id FROM inquiry WHERE tenant_id=$1 AND id=$2 RETURNING contact_id`,
        [...keys, draftId, userId],
      )
      // Reverse the display order so the link comes from the stored item ID, not the row index.
      const lines = await tx.query(
        `INSERT INTO quote_line(tenant_id,quote_id,position,product_id,description,quantity,unit,source_refs)
         SELECT tenant_id,$3,1-position,product_id,product_name,quantity,unit,
                jsonb_build_object('quantity',jsonb_build_object('from','inquiry_item','id',id))
         FROM inquiry_item WHERE tenant_id=$1 AND inquiry_id=$2`,
        [...keys, draftId],
      )
      expect(lines.rowCount).toBe(2)
      return header.rows[0]?.contact_id
    })
    expect(contact).toEqual(expect.any(String))

    async function checkHistory(panelLink: string | null) {
      await admin.asTenant({ ...member, readOnly: true }, async (tx) => {
        const items = await tx.query(
          `SELECT id,product_id,product_name,quantity::text AS qty,unit,attributes,note
             FROM inquiry_item WHERE tenant_id=$1 AND inquiry_id=$2 ORDER BY position`,
          keys,
        )
        expect(items.rows).toStrictEqual([
          {
            id: panelItem,
            product_id: panelLink,
            product_name: 'Desk panel P24',
            qty: '24.000',
            unit: 'pcs',
            attributes: { power: '24 W' },
            note: 'Warm white',
          },
          { id: mountItem, product_id: mount.id, product_name: 'Desk mount M1', qty: '2.000', unit: 'sets', attributes: { finish: 'matte' }, note: 'Black' },
        ])
        const header = await tx.query(
          `SELECT inquiry_id,contact_id,status,revision,number,approved_by,sent_at
             FROM quote WHERE tenant_id=$1 AND id=$2`,
          draftKeys,
        )
        expect(header.rows).toStrictEqual([
          { inquiry_id: inquiry.id, contact_id: contact, status: 'DRAFT', revision: 1, number: null, approved_by: null, sent_at: null },
        ])
        const lines = await tx.query(
          `SELECT product_id,description,quantity::text AS qty,unit,source_refs,price_source,unit_price_minor,amount_minor
             FROM quote_line WHERE tenant_id=$1 AND quote_id=$2 ORDER BY position`,
          draftKeys,
        )
        const unpriced = { price_source: null, unit_price_minor: null, amount_minor: null }
        expect(lines.rows).toStrictEqual([
          {
            ...unpriced,
            product_id: mount.id,
            description: 'Desk mount M1',
            qty: '2.000',
            unit: 'sets',
            source_refs: { quantity: { from: 'inquiry_item', id: mountItem } },
          },
          {
            ...unpriced,
            product_id: panelLink,
            description: 'Desk panel P24',
            qty: '24.000',
            unit: 'pcs',
            source_refs: { quantity: { from: 'inquiry_item', id: panelItem } },
          },
        ])
        const issued = await tx.query('SELECT revision FROM quote_version WHERE tenant_id=$1 AND quote_id=$2', draftKeys)
        expect(issued.rows).toStrictEqual([])
      })
    }

    await checkHistory(panel.id)
    // Only the synthetic panel in this disposable database is removed. The database,
    // not a test UPDATE, clears both foreign keys while the other product stays linked.
    await admin.asTenant(member, async (tx) => {
      const removed = await tx.query('DELETE FROM product WHERE tenant_id=$1 AND id=$2 RETURNING id', [tenantId, panel.id])
      expect(removed.rows).toStrictEqual([{ id: panel.id }])
    })
    await checkHistory(null)
    const replacement = await save(panel.slug, 'P36', '新版灯板')
    expect(new Set([panel.id, mount.id, replacement.id]).size).toBe(3)
    const current = await catalog.listTenantProductsFromDb(tenantId, userId)
    expect(current).toHaveLength(2)
    expect(current).toEqual(expect.arrayContaining([mount, replacement]))
    expect(await readMerchantProductDetail(admin, member, replacement.id)).toMatchObject({
      id: replacement.id,
      slug: panel.slug,
      modelNo: 'P36',
      nameZh: '新版灯板',
    })
    await checkHistory(null)
  } finally {
    await fixture.close()
  }
}, 120_000)
