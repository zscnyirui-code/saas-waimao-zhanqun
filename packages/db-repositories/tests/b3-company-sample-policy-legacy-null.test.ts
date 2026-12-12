import { createTestDb, type TestDb } from '@platform/db/testing'
import { setMerchantCompanySamplePolicy } from '@platform/db-repositories/company-sample-policy'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'b3210000-0000-4000-8000-000000000001'
const userId = 'b3210000-0000-4000-8000-000000000011'
const member = { tenantId, userId }
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations() })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
    VALUES ('${tenantId}', 'sample-policy-legacy-null', 'Synthetic Co', '甲', 'VN', 'lighting', '1.0');
    INSERT INTO user_account (id,email,display_name) VALUES ('${userId}','sample-null@example.test','Owner');
    INSERT INTO membership (tenant_id,user_id,role,status) VALUES ('${tenantId}','${userId}','OWNER','ACTIVE');
    INSERT INTO company_profile (tenant_id,trade_terms)
    VALUES ('${tenantId}','{"sample_policy":null,"incoterms":["FOB"]}');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// The existing merchant GET keeps own keys: JSON null is visible, while a missing key is omitted.
async function currentView() {
  return t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ terms: Record<string, unknown> | null }>(
      `SELECT (SELECT trade_terms FROM company_profile WHERE tenant_id = $1::uuid) AS terms
       WHERE app_member_can($1::uuid, 'fact.manage', 'read')`,
      [tenantId],
    )
    const stored = rows[0]?.terms
    if (stored === undefined || stored === null) return stored
    return Object.fromEntries(['sample_policy', 'incoterms'].filter((key) => Object.hasOwn(stored, key)).map((key) => [key, stored[key]]))
  })
}

it('B3-02 显式清除 SQL 旧 JSON null 时，已读取的字段消失；重试不会多写审计', async () => {
  const clear = { expectedSamplePolicy: null, samplePolicy: null }
  expect(await currentView()).toEqual({ sample_policy: null, incoterms: ['FOB'] })
  expect(await setMerchantCompanySamplePolicy(t.db, member, clear)).toEqual({ samplePolicy: null, changed: true })
  expect(await currentView()).toEqual({ incoterms: ['FOB'] })
  expect(await setMerchantCompanySamplePolicy(t.db, member, clear)).toEqual({ samplePolicy: null, changed: false })
  const audits = await t.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query("SELECT metadata FROM audit_log WHERE action = 'company_profile.sample_policy.set' AND tenant_id = $1::uuid", [tenantId]),
  )
  expect(audits.rows).toEqual([{ metadata: { field: 'sample_policy', operation: 'clear' } }])
})
