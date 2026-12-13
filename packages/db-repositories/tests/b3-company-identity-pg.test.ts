// B3-01 independent acceptance: only localized identity and the two private addresses are editable here.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const entry = '@platform/db-repositories/company-identity-repo'
const identity = {
  legalNames: { en: 'Fixture Lantern Company', vi: 'Công ty mẫu' },
  shortNames: { en: 'Fixture Light', vi: 'Đèn mẫu' },
  registeredAddress: 'Synthetic registered address 51',
  factoryAddress: 'Synthetic factory address 92',
}
const replacement = {
  legalNames: { en: 'Updated Fixture Ltd' }, shortNames: { en: 'Updated Fixture' },
  registeredAddress: null, factoryAddress: null,
}

describe('B3-01 PostgreSQL company identity', () => {
  let testDb: TestDb
  let tenantId: string, otherTenant: string, userId: string, viewer: string, outsider: string
  const open = async () => (await import(entry)).createCompanyIdentityRepository(testDb.db)

  beforeAll(async () => {
    testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0350' }), cache: true })
  }, 120_000)
  afterAll(async () => { if (testDb) await testDb.close() }, 30_000)

  beforeEach(async () => {
    tenantId = randomUUID(); otherTenant = randomUUID(); userId = randomUUID(); viewer = randomUUID(); outsider = randomUUID()
    await testDb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${tenantId}','identity-${tenantId.slice(0,8)}','Official A','测试甲','MY','lighting','1'),
        ('${otherTenant}','identity-${otherTenant.slice(0,8)}','Official B','测试乙','SG','lighting','1');
      INSERT INTO user_account (id,email,display_name) VALUES
        ${[userId,viewer,outsider].map((id,i) => `('${id}','${id}@example.test','Sample ${i}')`).join(',')};
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantId}','${userId}','EDITOR'),('${tenantId}','${viewer}','VIEWER'),('${otherTenant}','${outsider}','OWNER');
      RESET ROLE;`)
  })

  it('creates a missing identity and a fresh repository reads only supported fields', async () => {
    const member = { tenantId, userId }
    const first = await open()
    expect(await first.get(member)).toBeNull()
    await first.replace(member, identity)
    const second = await open()
    expect(await second.get(member)).toEqual(identity)
    expect(await second.get({ tenantId: otherTenant, userId: outsider })).toBeNull()
    const rows = await testDb.db.asTenant({ ...member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT actor_id, metadata FROM audit_log WHERE tenant_id=$1 AND action=$2', [tenantId,'brand.company_identity.set']))
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({ actor_id: userId })
    for (const value of [...Object.values(identity.legalNames), ...Object.values(identity.shortNames), identity.registeredAddress, identity.factoryAddress]) {
      expect(JSON.stringify(rows.rows)).not.toContain(value)
    }
  })

  it('replaces locale maps and clears nullable addresses without touching other profile data', async () => {
    const member = { tenantId, userId }
    const repo = await open()
    await repo.replace(member, identity)
    await testDb.admin.exec(`SET ROLE app_platform; UPDATE company_profile SET intro_zh='保留简介',target_markets=ARRAY['DE'],
      contacts='{"email":{"value":"fixture@example.test","public":false}}' WHERE tenant_id='${tenantId}'; RESET ROLE;`)
    await repo.replace(member, replacement)
    expect(await repo.get(member)).toEqual(replacement)
    const rows = await testDb.db.asTenant({ ...member, actor:'MEMBER',readOnly:true }, (tx) => tx.query(
      'SELECT intro_zh,target_markets,contacts FROM company_profile WHERE tenant_id=$1', [tenantId]))
    expect(rows.rows).toEqual([{ intro_zh:'保留简介', target_markets:['DE'], contacts:{ email:{ value:'fixture@example.test', public:false } } }])
  })

  it('checks membership and write permissions and rejects invalid replacement atomically', async () => {
    const member = { tenantId, userId }, sameTenantViewer = { tenantId, userId:viewer }, stranger = { tenantId, userId:outsider }
    const repo = await open()
    await repo.replace(member, identity)
    expect(await repo.get(sameTenantViewer)).toEqual(identity)
    await expect(repo.replace(sameTenantViewer, replacement)).rejects.toThrow()
    await expect(repo.get(stranger)).rejects.toThrow()
    await expect(repo.replace(stranger, replacement)).rejects.toThrow()
    for (const patch of [{ legalNames:{ xx:'Unsupported locale' } }, { shortNames:{ en:'  ' } }, { factoryAddress:'  ' }]) {
      await expect(repo.replace(member, { ...identity, ...patch })).rejects.toThrow()
    }
    expect(await repo.get(member)).toEqual(identity)
  })
})
