import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createExtendedPgRepositories } from '../src/index.ts'

const tenantA = 'aaaaaaa1-0000-4000-8000-000000000001'
const tenantB = 'bbbbbbb2-0000-4000-8000-000000000002'
const member = 'ddddddd4-0000-4000-8000-000000000004'
const coworker = 'eeeeeee5-0000-4000-8000-000000000005'
let db: TestDb

function bind(tenantId: string, userId: string, address: string) {
  return createExtendedPgRepositories(db.db).upsertNotificationBindingInDb({ tenantId, userId, channel: 'TELEGRAM', address })
}
function read(tenantId: string, userId: string) {
  return db.db.asTenant(
    { tenantId, userId, actor: 'MEMBER' },
    async (tx) =>
      (
        await tx.query<{ address: string; verified: boolean }>(
          "SELECT address, verified_at IS NOT NULL AS verified FROM notification_binding WHERE channel = 'TELEGRAM'",
        )
      ).rows,
  )
}

describe('A6-13: Telegram binding persistence on the migrated database', () => {
  beforeAll(async () => {
    db = await createTestDb()
    await db.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${tenantA}', 'binding-a', 'Binding A', '甲', 'MY', 'lighting', '1.0'),
        ('${tenantB}', 'binding-b', 'Binding B', '乙', 'SG', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${member}', 'member@binding.example', 'M'), ('${coworker}', 'coworker@binding.example', 'C');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantA}', '${member}', 'OWNER'), ('${tenantB}', '${member}', 'OWNER'), ('${tenantA}', '${coworker}', 'SALES');
      RESET ROLE;`)
  }, 60000)
  afterAll(async () => {
    if (db) await db.close()
  }, 30000)

  it('stores chat IDs as text, retains verification on exact replay, and requires new verification after a change', async () => {
    const first = await bind(tenantA, member, '450000000012345')
    expect(first).toMatchObject({ channel: 'TELEGRAM', address: '450000000012345' })
    expect(await read(tenantA, member)).toEqual([{ address: '450000000012345', verified: false }])
    // Fixture for an already confirmed binding. The repository does not perform Telegram confirmation.
    await db.db.asTenant({ tenantId: tenantA, userId: member, actor: 'MEMBER' }, (tx) =>
      tx.query('UPDATE notification_binding SET verified_at = now() WHERE id = $1::uuid', [first.id]),
    )
    expect((await bind(tenantA, member, '450000000012345')).id).toBe(first.id)
    expect(await read(tenantA, member)).toEqual([{ address: '450000000012345', verified: true }])
    expect((await bind(tenantA, member, '450000000012346')).id).toBe(first.id)
    expect(await read(tenantA, member)).toEqual([{ address: '450000000012346', verified: false }])
  })

  it('keeps member and tenant bindings separate for the same Telegram chat ID', async () => {
    const a = await bind(tenantA, coworker, '10001')
    const b = await bind(tenantB, member, '10001')
    expect(a.id).not.toBe(b.id)
    await bind(tenantA, coworker, '10002')
    expect(await read(tenantA, coworker)).toEqual([{ address: '10002', verified: false }])
    expect(await read(tenantB, member)).toEqual([{ address: '10001', verified: false }])
  })
})
