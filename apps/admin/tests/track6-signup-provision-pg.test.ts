import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

let t: TestDb

describe('Track 6 P0 · 1065 real PG signup provisioning + legal RPCs + USER audit_log', () => {
  beforeAll(async () => {
    t = await createTestDb({ files: loadMigrations(), cache: false })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO legal_document_version (doc_type, version, effective_at)
      VALUES
        ('TERMS', '2026-12-01', now() - interval '1 day'),
        ('PRIVACY', '2026-12-01', now() - interval '1 day'),
        ('AUP', '2026-12-01', now() - interval '1 day'),
        ('DPA', '2026-12-01', now() - interval '1 day')
      ON CONFLICT DO NOTHING;
      RESET ROLE;
    `)
  }, 60_000)

  afterAll(async () => {
    if (t) await t.close()
  })

  it('provisions tenant, OWNER membership, site, 4 legal_acceptance rows, and USER audit_log under app_auth without 42501', async () => {
    const provisioned = await t.db.asAuth({}, async (tx) => {
      const legalRes = await tx.query<{ doc_type: string; version: string }>(`SELECT doc_type, version FROM a1_list_effective_public_legal_versions()`)
      expect(legalRes.rows).toHaveLength(4)

      const res = await tx.query<{
        out_tenant_id: string
        out_user_id: string
        out_workspace_slug: string
        out_workspace_name: string
      }>(`SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, $6)`, [
        'fresh-signup-owner@example.com',
        'Fresh Lighting Co',
        'fresh-lighting-co',
        'lighting',
        'en',
        null,
      ])
      const row = res.rows[0]
      expect(row).toBeDefined()
      if (!row) throw new Error('provisioned row missing')

      for (const lr of legalRes.rows) {
        await tx.query(`SELECT a1_record_signup_legal_acceptance($1::uuid, $2::uuid, $3, $4, $5::inet)`, [
          row.out_tenant_id,
          row.out_user_id,
          lr.doc_type,
          lr.version,
          '203.0.113.10',
        ])
      }
      return row
    })

    // Independent SQL readback under tenant RLS
    await t.db.asTenant({ tenantId: provisioned.out_tenant_id, userId: provisioned.out_user_id, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const tenantRes = await tx.query<{ slug: string }>(`SELECT slug FROM tenant WHERE id = $1::uuid`, [provisioned.out_tenant_id])
      expect(tenantRes.rows).toHaveLength(1)
      expect(tenantRes.rows[0]?.slug).toBe('fresh-lighting-co')

      const memRes = await tx.query<{ role: string; status: string }>(`SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, [
        provisioned.out_tenant_id,
        provisioned.out_user_id,
      ])
      expect(memRes.rows).toEqual([{ role: 'OWNER', status: 'ACTIVE' }])

      const siteRes = await tx.query<{ status: string }>(`SELECT status FROM site WHERE tenant_id = $1::uuid`, [provisioned.out_tenant_id])
      expect(siteRes.rows).toHaveLength(1)

      const accRes = await tx.query<{ doc_type: string; doc_version: string }>(
        `SELECT doc_type, doc_version FROM legal_acceptance WHERE tenant_id = $1::uuid ORDER BY doc_type`,
        [provisioned.out_tenant_id],
      )
      expect(accRes.rows).toEqual([
        { doc_type: 'AUP', doc_version: '2026-12-01' },
        { doc_type: 'DPA', doc_version: '2026-12-01' },
        { doc_type: 'PRIVACY', doc_version: '2026-12-01' },
        { doc_type: 'TERMS', doc_version: '2026-12-01' },
      ])

      const auditRes = await tx.query<{ actor_type: string; action: string; staff_id: string | null }>(
        `SELECT actor_type, action, staff_id FROM audit_log WHERE tenant_id = $1::uuid AND action = 'tenant.self_signup.provisioned'`,
        [provisioned.out_tenant_id],
      )
      expect(auditRes.rows).toEqual([{ actor_type: 'USER', action: 'tenant.self_signup.provisioned', staff_id: null }])
    })
  })
})
