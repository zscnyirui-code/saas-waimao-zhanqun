import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const publicEntry = '@platform/db-repositories/company-contacts-repo'
const contacts = {
  email: { value: 'sales@synthetic.example', public: true },
  phone: { value: '+12025550123', public: false },
  whatsapp: { value: '+12025550124', public: true },
  wechat: { value: 'private-test-handle', public: false },
  address: { value: 'Synthetic factory address', public: false },
}

describe('B3-03 · 企业联系方式及逐项披露', () => {
  let t: TestDb
  let tenantId: string
  let userId: string
  let viewer: string
  let other: string
  let otherTenant: string
  const open = async () => (await import(publicEntry)).createCompanyContactsRepository(t.db)

  beforeAll(async () => {
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0100-0350' }) })
  }, 120_000)
  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  beforeEach(async () => {
    tenantId = randomUUID()
    otherTenant = randomUUID()
    userId = randomUUID()
    viewer = randomUUID()
    other = randomUUID()
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${tenantId}','contacts-${tenantId.slice(0, 8)}','Synthetic Co','测试甲','CN','lighting','1.0'),
        ('${otherTenant}','contacts-${otherTenant.slice(0, 8)}','Synthetic GmbH','测试乙','DE','lighting','1.0');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${userId}','${userId}@example.test','Editor'), ('${viewer}','${viewer}@example.test','Reader'), ('${other}','${other}@example.test','Other');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantId}','${userId}','EDITOR'), ('${tenantId}','${viewer}','VIEWER'), ('${otherTenant}','${other}','OWNER');
      RESET ROLE;
    `)
  })

  it('可创建缺省档案；新仓储重读全部联系方式，对外视图只含明确公开的值', async () => {
    const repo = await open()
    const member = { tenantId, userId }
    expect(await repo.get(member)).toEqual({})
    expect(await repo.forPublication(member)).toEqual({})
    await repo.replace(member, contacts)
    const reader = await open()
    expect(await reader.get(member)).toEqual(contacts)
    expect(await reader.forPublication(member)).toEqual({ email: contacts.email.value, whatsapp: contacts.whatsapp.value })
    const stored = await t.db.asTenant({ ...member, actor: 'MEMBER' }, (tx) => tx.query('SELECT contacts FROM company_profile WHERE tenant_id=$1', [tenantId]))
    expect(stored.rows).toEqual([{ contacts }])
  })

  it('替换能撤下旧项目和公开状态，不抹掉公司档案其他字段；允许清空', async () => {
    const repo = await open()
    const member = { tenantId, userId }
    await t.admin.exec(`SET ROLE app_platform; INSERT INTO company_profile (tenant_id,intro_zh) VALUES ('${tenantId}','保留此简介'); RESET ROLE;`)
    await repo.replace(member, contacts)
    const replacement = { email: { value: contacts.email.value, public: false }, address: { value: 'Public synthetic address', public: true } }
    await repo.replace(member, replacement)
    expect(await repo.get(member)).toEqual(replacement)
    expect(await repo.forPublication(member)).toEqual({ address: 'Public synthetic address' })
    await repo.replace(member, {})
    expect(await repo.get(member)).toEqual({})
    const stored = await t.db.asTenant({ ...member, actor: 'MEMBER' }, (tx) => tx.query('SELECT intro_zh FROM company_profile WHERE tenant_id=$1', [tenantId]))
    expect(stored.rows).toEqual([{ intro_zh: '保留此简介' }])
  })

  it('允许只读角色查看，但不能替换；两租户隔离，非成员也不能调用披露视图', async () => {
    const repo = await open()
    const member = { tenantId, userId }
    await repo.replace(member, contacts)
    const readOnly = { tenantId, userId: viewer }
    expect(await repo.get(readOnly)).toEqual(contacts)
    await expect(repo.replace(readOnly, {})).rejects.toThrow()
    expect(await repo.get({ tenantId: otherTenant, userId: other })).toEqual({})
    const crossed = { tenantId, userId: other }
    await expect(repo.get(crossed)).rejects.toThrow()
    await expect(repo.forPublication(crossed)).rejects.toThrow()
    await expect(repo.replace(crossed, {})).rejects.toThrow()
    expect(await repo.get(member)).toEqual(contacts)
  })

  it('仅布尔值 true 才能公开；无效替换原子失败，审计不抄联系方式或值', async () => {
    const repo = await open()
    const member = { tenantId, userId }
    await repo.replace(member, contacts)
    await expect(repo.replace(member, { phone: { value: '+12025550199', public: 'false' } })).rejects.toThrow()
    await expect(repo.replace(member, { address: { value: '   ', public: true } })).rejects.toThrow()
    expect(await repo.get(member)).toEqual(contacts)
    const audit = await t.db.asTenant({ ...member, actor: 'MEMBER' }, (tx) =>
      tx.query('SELECT actor_id, metadata FROM audit_log WHERE tenant_id=$1 AND action=$2', [tenantId, 'brand.contacts.set']),
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]).toMatchObject({ actor_id: userId })
    for (const { value } of Object.values(contacts)) expect(JSON.stringify(audit.rows)).not.toContain(value)
  })
})
