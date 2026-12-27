// #79 /products/variants: adding, changing and deleting a variant each leave an audit_log row.
import { describe, expect, it } from 'vitest'
import { createMerchantProductVariant, deleteMerchantProductVariant, updateMerchantProductVariant } from '@/server/product-variant-write'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb } from '../../../packages/db/src/testing'

describe('#79 variant writes are audited', () => {
  it('records create, update and delete with the acting member', async () => {
    const tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    const ids = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
                      VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`)
      await tx.query(`INSERT INTO user_account (email, display_name) VALUES ('boss@x.test', 'boss')`)
      const who = (
        await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
           WHERE t.slug = 'acme' AND u.email = 'boss@x.test' RETURNING tenant_id::text AS "tenantId", user_id::text AS "userId"`,
        )
      ).rows[0]
      const product = (
        await tx.query<{ id: string }>(
          `INSERT INTO product (tenant_id, slug, name_zh, status) SELECT id, 'dl-1', 'dl-1', 'DRAFT' FROM tenant RETURNING id::text`,
        )
      ).rows[0]
      return { who: who as { tenantId: string; userId: string }, productId: (product as { id: string }).id }
    })
    const session = ids.who as Parameters<typeof createMerchantProductVariant>[1]
    const input = { modelNo: 'DL-1-W', sku: null, optionValues: { colour: 'white' } }
    const { id } = await createMerchantProductVariant(db, session, ids.productId, input)
    await updateMerchantProductVariant(db, session, ids.productId, id, { ...input, modelNo: 'DL-1-WW' })
    await deleteMerchantProductVariant(db, session, ids.productId, id)
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query(
          `SELECT action, actor_id::text AS actor, target_id::text AS target, metadata->>'variantId' AS variant
           FROM audit_log WHERE action LIKE 'product.variant.%' ORDER BY action`,
        )
      ).rows
    })
    expect(rows).toEqual(
      ['create', 'delete', 'update'].map((a) => ({ action: `product.variant.${a}`, actor: ids.who.userId, target: ids.productId, variant: id })),
    )
    await tdb.close()
  }, 120_000)
})
