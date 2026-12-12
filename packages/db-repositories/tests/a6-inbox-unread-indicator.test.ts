import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

const ta = 'a6000000-0000-4000-8000-000000000001'
const tb = 'a6000000-0000-4000-8000-000000000002'
const member = 'a6000000-0000-4000-8000-000000000011'
const colleague = 'a6000000-0000-4000-8000-000000000012'
const empty = 'a6000000-0000-4000-8000-000000000013'

describe('A6 · in-app inbox unread indicator', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0154' }) })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
      VALUES ('${ta}','a6-indicator-a','A','A','MY','lighting','1'), ('${tb}','a6-indicator-b','B','B','MY','lighting','1');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${member}','member@example.test','Member'), ('${colleague}','colleague@example.test','Colleague'), ('${empty}','empty@example.test','Empty');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${ta}','${member}','OWNER'), ('${tb}','${member}','OWNER'), ('${ta}','${colleague}','EDITOR'), ('${ta}','${empty}','VIEWER');
      INSERT INTO notification (tenant_id,user_id,template_key,payload,dedupe_key,created_at,read_at)
        VALUES ('${ta}','${member}','site.published','{}','read','2026-06-01','2026-06-02'),
               ('${tb}','${member}','site.published','{}','other-tenant','2026-06-01',NULL),
               ('${ta}','${colleague}','site.published','{}','old-unread','2026-01-01',NULL);
      INSERT INTO notification (tenant_id,user_id,template_key,payload,dedupe_key,created_at,read_at)
        SELECT '${ta}','${colleague}','site.published','{}','newer-'||i,
          DATE '2026-02-01'+i, DATE '2026-02-02'+i FROM generate_series(1,120) i;
      RESET ROLE;
    `)
  }, 60_000)
  afterAll(async () => {
    if (t) await t.close()
  })

  const check = async (tenantId: string, userId: string) => {
    const { hasUnreadInAppNotification } = await import('@platform/db-repositories/notification-unread-indicator')
    return hasUnreadInAppNotification(t.db, { tenantId, userId })
  }

  it('does not light up an empty or already-read inbox because another member or tenant has unread rows', async () => {
    expect(await check(ta, empty)).toBe(false)
    expect(await check(ta, member)).toBe(false)
    expect(await check(tb, member)).toBe(true)
  })

  it('sees unread rows beyond the first page and does not change their read state', async () => {
    const readSnapshot = async () =>
      t.db.asTenant(
        { tenantId: ta, userId: colleague, actor: 'MEMBER', readOnly: true },
        async (tx) => (await tx.query('SELECT id,read_at,updated_at FROM notification WHERE tenant_id=$1 AND user_id=$2 ORDER BY id', [ta, colleague])).rows,
      )
    const original = await readSnapshot()
    expect(original).toHaveLength(121)
    expect(await check(ta, colleague)).toBe(true)
    expect(await check(ta, colleague)).toBe(true)
    expect(await readSnapshot()).toEqual(original)
  })
})
