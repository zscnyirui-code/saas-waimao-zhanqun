import { createTestDb, type TestDb } from '@platform/db/testing'
import { createCompanyContactsRepository } from '@platform/db-repositories/company-contacts-repo'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'b3030000-0000-4000-8000-' + String(n).padStart(12, '0')
const first = id(1)
const second = id(2)
const owner = id(3)
const editor = id(4)
const finance = id(5)
const sales = id(6)
const member = (userId: string, tenantId = first) => ({ tenantId, userId })
const contact = (value: string, visible: boolean) => ({ value, public: visible })
const email = 'fixture@example.test'
const phone = '+12025550142'
const address = 'Synthetic contact address'

describe('B3-03 · disclosure consent under the full migrated schema', () => {
  let t: TestDb
  const open = () => createCompanyContactsRepository(t.db)
  beforeAll(async () => {
    t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${first}','b3-contacts-first','Fixture A','测试甲','VN','lighting','1.0'),
        ('${second}','b3-contacts-second','Fixture B','测试乙','VN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${owner}','owner@example.test','Owner'), ('${editor}','editor@example.test','Editor'),
        ('${finance}','finance@example.test','Finance'), ('${sales}','sales@example.test','Sales');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${first}','${owner}','OWNER'), ('${second}','${owner}','OWNER'),
        ('${first}','${editor}','EDITOR'), ('${second}','${editor}','VIEWER'),
        ('${first}','${finance}','FINANCE'), ('${first}','${sales}','SALES');
      INSERT INTO company_profile (tenant_id,registered_address,trade_terms,contacts) VALUES
        ('${first}','Private registered address','{"ports":["Da Nang"]}','{}'),
        ('${second}',NULL,'{}','{"wechat":{"value":"second-only","public":true}}');
      RESET ROLE;`)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  }, 30_000)

  it('withdraws public values without replacing other profile columns or logging the values', async () => {
    const actor = member(owner)
    await open().replace(actor, { email: contact(email, true), phone: contact(phone, false) })
    expect(await open().forPublication(actor)).toEqual({ email })

    const hidden = { email: contact(email, false), phone: contact(phone, false), address: contact(address, false) }
    await open().replace(actor, hidden)
    expect(await open().get(actor)).toEqual(hidden)
    expect(await open().forPublication(actor)).toEqual({})
    await t.db.asTenant({ ...actor, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const profile = await tx.query('SELECT registered_address,trade_terms FROM company_profile WHERE tenant_id=$1', [first])
      expect(profile.rows).toEqual([{ registered_address: 'Private registered address', trade_terms: { ports: ['Da Nang'] } }])
      const audit = await tx.query("SELECT actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='brand.contacts.set' AND actor_id=$2", [first, owner])
      expect(audit.rows).toHaveLength(2)
      for (const value of [email, phone, address]) expect(JSON.stringify(audit.rows)).not.toContain(value)
    })
  })

  it('rechecks permissions on each call, including after demotion or suspension in only one tenant', async () => {
    const repo = open()
    const a = member(editor)
    const b = member(editor, second)
    await repo.replace(a, { phone: contact(phone, true) })
    expect(await repo.forPublication(a)).toEqual({ phone })
    expect(await repo.forPublication(b)).toEqual({ wechat: 'second-only' })
    await expect(repo.replace(b, {})).rejects.toThrow()

    await t.admin.exec(`SET ROLE app_platform;
      UPDATE membership SET role='VIEWER' WHERE tenant_id='${first}' AND user_id='${editor}';
      RESET ROLE;`)
    expect(await repo.forPublication(a)).toEqual({ phone })
    await expect(repo.replace(a, {})).rejects.toThrow()
    await t.admin.exec(`SET ROLE app_platform;
      UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id='${first}' AND user_id='${editor}';
      RESET ROLE;`)
    for (const denied of [a, member(finance), member(sales)]) {
      await expect(repo.get(denied)).rejects.toThrow()
      await expect(repo.forPublication(denied)).rejects.toThrow()
      await expect(repo.replace(denied, {})).rejects.toThrow()
    }
    expect(await repo.forPublication(b)).toEqual({ wechat: 'second-only' })
    expect(await repo.forPublication(member(owner))).toEqual({ phone })
  })
})
