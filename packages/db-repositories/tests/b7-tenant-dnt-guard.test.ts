import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantGlossaryLock } from '@platform/db-repositories/merchant-glossary-lock'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const a = 'b7120000-0000-4000-8000-000000000001'
const b = 'b7120000-0000-4000-8000-000000000002'
const userId = 'b7120000-0000-4000-8000-000000000011'
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0360' }) })
  await t.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,status,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
    ('${a}','SUSPENDED','held-dnt-a','A','甲','CN','lighting','1.0'),('${b}','CLOSED','held-dnt-b','B','乙','CN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','synth-dnt@example.test','Editor');
    INSERT INTO membership(tenant_id,user_id,role,status) VALUES ('${a}','${userId}','EDITOR','ACTIVE'),('${b}','${userId}','EDITOR','ACTIVE');
    INSERT INTO glossary_term(tenant_id,source_locale,source_term,locale,target,do_not_translate,origin) VALUES
      ('${a}','en','Existing','de','Existing',true,'MERCHANT'),('${b}','en','Existing','de','Existing',true,'MERCHANT');
    RESET ROLE;`)
}, 120000)
afterAll(async () => { await t?.close() })

describe('member DNT mutation rejects an inactive tenant even if the member is active', () => {
  it.each([['SUSPENDED', a], ['CLOSED', b]])('%s denies changes, preserves rows and emits no audit', async (_status, tenantId) => {
    const scope = {tenantId, userId}
    const change = {sourceLocale:'en', targetLocale:'de'}
    const lock = {...change, sourceTerm:'Another', locked:true} as const
    const unlock = {...change, sourceTerm:'Existing', locked:false, target:'Neuer'} as const
    for (const input of [lock, unlock]) await expect(setMerchantGlossaryLock(t.db, scope, input)).rejects.toMatchObject({ code: 'forbidden' })
    const rows = () => t.db.asPlatform({staffId:'00000000-0000-4000-8000-000000000000', reason:'Synthetic fixture inspection'}, async (tx) => ({
       terms: (await tx.query('SELECT source_term,target,do_not_translate AS locked FROM glossary_term WHERE tenant_id=$1 ORDER BY source_term', [tenantId])).rows,
       audit: Number((await tx.query<{n:string}>("SELECT count(*)::text AS n FROM audit_log WHERE tenant_id=$1 AND action='glossary.set_lock'", [tenantId])).rows[0]?.n),
    }))
    expect(await rows()).toEqual({terms:[{source_term:'Existing',target:'Existing',locked:true}], audit:0})
    // Simulate normal reactivation only for SUSPENDED: this test never assumes CLOSED is recoverable.
    if (_status === 'SUSPENDED') {
      await t.admin.exec(`SET ROLE app_platform; UPDATE tenant SET status='ACTIVE' WHERE id='${a}'; RESET ROLE;`)
      await expect(setMerchantGlossaryLock(t.db, scope, lock)).resolves.toBe(true)
      await expect(setMerchantGlossaryLock(t.db, scope, unlock)).resolves.toBe(true)
      expect(await rows()).toEqual({terms:[{source_term:'Another',target:'Another',locked:true},{source_term:'Existing',target:'Neuer',locked:false}], audit:2})
    }
  })
})
