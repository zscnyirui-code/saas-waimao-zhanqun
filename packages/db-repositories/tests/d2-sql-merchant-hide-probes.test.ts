import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

const id = (n: number) => `d2050000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenant, other, member, normal, probe, otherNormal, otherProbe] = [1, 2, 3, 4, 5, 6, 7].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]

describe('D1-07 / D2 merchant inbox omits synthetic self-check inquiries', () => {
  let fixture: TestDb
  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0500' }) })
    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenant}', 'd2-probe-a', 'Example A', '甲', 'CN', 'lighting', '1.0'),
             ('${other}', 'd2-probe-b', 'Example B', '乙', 'CN', 'lighting', '1.0');
      INSERT INTO user_account (id,email,display_name) VALUES ('${member}', 'editor@example.test', 'Sample editor');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenant}','${member}','EDITOR');
      INSERT INTO inquiry (id,tenant_id,channel,message,is_test) VALUES
        ('${normal}','${tenant}','MANUAL','Synthetic sample',false), ('${probe}','${tenant}','MANUAL','Synthetic sample',true),
        ('${otherNormal}','${other}','MANUAL','Synthetic sample',false), ('${otherProbe}','${other}','MANUAL','Synthetic sample',true);
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await fixture?.close()
  })

  it('returns only the member’s own ordinary inquiry', async () => {
    const repos = createPgDatabaseRepositories(fixture.db)
    const rows = await repos.listTenantInquiriesFromDb(tenant, member)
    expect(rows.map((row) => row.id)).toEqual([normal])
  })

  it('retains the tenant’s own probe for an authorized system read after a member lists inquiries', async () => {
    const repos = createPgDatabaseRepositories(fixture.db)
    await repos.listTenantInquiriesFromDb(tenant, member)
    const rows = await repos.listTenantInquiriesFromDb(tenant)
    expect(rows.map((row) => row.id).sort()).toEqual([normal, probe].sort())
  })
})
