import { createTestDb } from '@platform/db/testing'
import { setMerchantCompanyPorts } from '@platform/db-repositories/company-ports'
import { setMerchantCompanySamplePolicy } from '@platform/db-repositories/company-sample-policy'
import { setMerchantCompanyWarrantyAfterSales } from '@platform/db-repositories/company-warranty-after-sales'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

it('B3-02 · independent trade-term writers preserve each other on patch, retry, conflict and clear', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  try {
    const tenantId = 'b3020242-0000-4000-8000-000000000001'
    const owner = { tenantId, userId: 'b3020242-0000-4000-8000-000000000002' }
    const admin = { tenantId, userId: 'b3020242-0000-4000-8000-000000000003' }
    const editor = { tenantId, userId: 'b3020242-0000-4000-8000-000000000004' }
    const untouched = { incoterms: ['FOB'], payment_methods: ['T/T'] }
    const initial = { ...untouched, ports: ['Da Nang'], sample_policy: 'On request', warranty: '12 months', after_sales: 'Email support' }
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','b3-terms-writers','Fixture','测试','VN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${owner.userId}','owner@example.test','Owner'), ('${admin.userId}','admin@example.test','Admin'),
        ('${editor.userId}','editor@example.test','Editor');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantId}','${owner.userId}','OWNER'), ('${tenantId}','${admin.userId}','ADMIN'), ('${tenantId}','${editor.userId}','EDITOR');
      INSERT INTO company_profile (tenant_id,trade_terms) VALUES ('${tenantId}','${JSON.stringify(initial)}');
      RESET ROLE;`)

    const snapshot = () =>
      t.db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const { rows } = await tx.query('SELECT trade_terms,updated_at::text FROM company_profile WHERE tenant_id=$1', [tenantId])
        const log = await tx.query("SELECT actor_id,action,metadata FROM audit_log WHERE tenant_id=$1 AND action LIKE 'company_profile.%' ORDER BY action,id", [
          tenantId,
        ])
        return { profile: rows[0], audit: log.rows }
      })

    const ports = { expectedPorts: initial.ports, ports: ['Hai Phong', 'Da Nang'] }
    const sample = { expectedSamplePolicy: initial.sample_policy, samplePolicy: 'Sample on approval' }
    const pair = { expectedWarranty: initial.warranty, expectedAfterSales: initial.after_sales, warranty: '24 months', afterSales: 'Remote service' }
    const apply = () =>
      Promise.all([
        setMerchantCompanyWarrantyAfterSales(t.db, editor, pair),
        setMerchantCompanyPorts(t.db, owner, ports),
        setMerchantCompanySamplePolicy(t.db, admin, sample),
      ])
    expect((await apply()).map((result) => result.changed)).toEqual([true, true, true])
    const saved = await snapshot()
    const neighbours = { ...untouched, ports: ports.ports, sample_policy: sample.samplePolicy }
    expect(saved.profile).toMatchObject({ trade_terms: { ...neighbours, warranty: pair.warranty, after_sales: pair.afterSales } })
    expect(saved.audit).toMatchObject([
      { actor_id: owner.userId, action: 'company_profile.ports.set' },
      { actor_id: admin.userId, action: 'company_profile.sample_policy.set' },
      { actor_id: editor.userId, action: 'company_profile.warranty_after_sales.set' },
    ])
    for (const term of [...ports.ports, sample.samplePolicy, pair.warranty, pair.afterSales]) {
      expect(JSON.stringify(saved.audit)).not.toContain(term)
    }

    expect((await apply()).map((result) => result.changed)).toEqual([false, false, false])
    await expect(setMerchantCompanyWarrantyAfterSales(t.db, editor, { ...pair, afterSales: 'Obsolete edit' })).rejects.toMatchObject({ code: 'conflict' })
    expect(await snapshot()).toEqual(saved)

    await setMerchantCompanyWarrantyAfterSales(t.db, editor, {
      expectedWarranty: pair.warranty,
      expectedAfterSales: pair.afterSales,
      warranty: null,
      afterSales: null,
    })
    const cleared = await snapshot()
    expect(cleared.profile?.trade_terms).toEqual(neighbours)
    expect(cleared.audit).toHaveLength(4)
  } finally {
    await t.close()
  }
}, 120_000)
