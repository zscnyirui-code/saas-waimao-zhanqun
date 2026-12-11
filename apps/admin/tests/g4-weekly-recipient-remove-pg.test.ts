import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE } from '../src/app/api/reports/weekly/recipients/[userId]/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (i: number) => `92400011-0000-4000-8000-${String(i).padStart(12, '0')}`
const [ta, tb, owner, admin, recipient, foreign, paused, rowA, rowB, rowForeign, rowRollback] = Array.from({ length: 11 }, (_, i) => id(i + 1)) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const origin = 'https://admin.example.test'
let fx: TestDb
const remove = (userId: string, from: string | null = origin) =>
  DELETE(
    new Request(`${origin}/api/reports/weekly/recipients/${userId}`, {
      method: 'DELETE',
      headers: from === null ? {} : { Origin: from },
    }),
    { params: Promise.resolve({ userId }) },
  )
const asOwner = (tenantId: string, sql: string, params: readonly unknown[] = []) =>
  fx.db.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, (tx) => tx.query(sql, params))
async function extras(t: string) {
  return (await asOwner(t, 'SELECT id,user_id FROM weekly_report_recipient ORDER BY id')).rows
}
async function audit(t: string, target: string) {
  return (await asOwner(t, "SELECT actor_id,actor_type,target_id FROM audit_log WHERE action='weekly_report_recipient.remove' AND target_id=$1", [target])).rows
}
beforeAll(async () => {
  fx = await createTestDb()
  await fx.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
    ('${ta}','g4-remove-a','Tenant A','租户甲','SG','lighting','1.0'), ('${tb}','g4-remove-b','Tenant B','租户乙','SG','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${owner}','g4-revoke-owner@example.test','Owner'), ('${admin}','g4-revoke-admin@example.test','Admin'), ('${recipient}','g4-revoke-viewer@example.test','Viewer'),
      ('${foreign}','g4-revoke-foreign@example.test','Another'), ('${paused}','g4-revoke-paused@example.test','Paused');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${ta}','${owner}','OWNER','ACTIVE',null),('${ta}','${admin}','ADMIN','ACTIVE',null),('${ta}','${recipient}','VIEWER','ACTIVE',null),('${ta}','${paused}','ADMIN','SUSPENDED',now()),
      ('${tb}','${owner}','OWNER','ACTIVE',null),('${tb}','${recipient}','VIEWER','ACTIVE',null),('${tb}','${foreign}','SALES','ACTIVE',null);
    RESET ROLE;
    CREATE FUNCTION fixture_g4_remove_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN IF NEW.action='weekly_report_recipient.remove' AND NEW.target_id='${rowRollback}'::uuid THEN
        RAISE EXCEPTION 'synthetic audit failure used for rollback check';
      END IF; RETURN NEW; END $body$;
    CREATE TRIGGER fixture_g4_remove_audit_fault BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fixture_g4_remove_audit_fault();
  `)
}, 120000)
afterAll(async () => {
  await fx?.close()
})
beforeEach(async () => {
  currentSession.mockReset().mockResolvedValue({ tenantId: ta, userId: owner })
  getDb.mockReset().mockResolvedValue(fx.db)
  await fx.admin.exec(`SET ROLE app_platform; DELETE FROM weekly_report_recipient WHERE tenant_id IN ('${ta}','${tb}');
    INSERT INTO weekly_report_recipient(id,tenant_id,user_id,added_by) VALUES
      ('${rowA}','${ta}','${recipient}','${owner}'), ('${rowB}','${tb}','${recipient}','${owner}'), ('${rowForeign}','${tb}','${foreign}','${owner}');
    RESET ROLE;`)
})
describe('G4-04 current owner removes one explicit weekly recipient', () => {
  it('deletes only the current tenant row; retry is private, empty and does not log twice', async () => {
    const n = (await audit(ta, rowA)).length
    for (let i = 0; i < 2; i++) {
      const response = await remove(recipient)
      expect(response.status).toBe(204)
      expect(await response.text()).toBe('')
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    }
    expect(await extras(ta)).toEqual([])
    expect(await extras(tb)).toEqual([
      { id: rowB, user_id: recipient },
      { id: rowForeign, user_id: foreign },
    ])
    const rows = await audit(ta, rowA)
    expect(rows.length).toBe(n + 1)
    expect(rows.at(-1)).toEqual({ actor_id: owner, actor_type: 'USER', target_id: rowA })
    expect((await asOwner(ta, 'SELECT count(*)::int AS n FROM weekly_report')).rows).toEqual([{ n: 0 }])
    expect((await asOwner(ta, 'SELECT count(*)::int AS n FROM outbound_message')).rows).toEqual([{ n: 0 }])
  })
  it('implicit owner, unknown UUID, foreign-only recipient and unregistered local member are indistinguishable no-ops', async () => {
    const before = (await asOwner(ta, "SELECT count(*)::int AS n FROM audit_log WHERE action='weekly_report_recipient.remove'")).rows
    for (const target of [owner, id(99), foreign, admin]) {
      const response = await remove(target)
      expect(response.status).toBe(204)
      expect(await response.text()).toBe('')
    }
    expect(await extras(ta)).toEqual([{ id: rowA, user_id: recipient }])
    expect((await asOwner(ta, "SELECT count(*)::int AS n FROM audit_log WHERE action='weekly_report_recipient.remove'")).rows).toEqual(before)
    expect((await asOwner(ta, "SELECT user_id FROM membership WHERE role='OWNER' AND status='ACTIVE'")).rows).toEqual([{ user_id: owner }])
  })
  it('admin, viewer, suspended member and nonmember cannot remove a recipient, even with a claimed role in the session', async () => {
    for (const userId of [admin, recipient, paused, foreign]) {
      currentSession.mockResolvedValue({ tenantId: ta, userId, role: 'OWNER' })
      const response = await remove(recipient)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ code: 'forbidden' })
    }
    expect(await extras(ta)).toEqual([{ id: rowA, user_id: recipient }])
  })
  it('rejects missing session, invalid id, missing origin and cross-site mutation before data access', async () => {
    expect((await remove('not-a-uuid')).status).toBe(400)
    for (const from of [null, 'https://other.example.test']) expect((await remove(recipient, from)).status).toBe(403)
    currentSession.mockResolvedValue(null)
    expect((await remove(recipient)).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it('rolls back deletion when audit append fails; no private database error reaches the client', async () => {
    await fx.admin.exec(
      `SET ROLE app_platform; DELETE FROM weekly_report_recipient WHERE id='${rowA}'; INSERT INTO weekly_report_recipient(id,tenant_id,user_id,added_by) VALUES ('${rowRollback}','${ta}','${recipient}','${owner}'); RESET ROLE;`,
    )
    const response = await remove(recipient)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'external_unavailable' })
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await extras(ta)).toEqual([{ id: rowRollback, user_id: recipient }])
    expect(await audit(ta, rowRollback)).toEqual([])
  })
})
