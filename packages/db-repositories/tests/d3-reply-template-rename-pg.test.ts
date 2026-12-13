// Dot3 S2 · D3-07 / A2-02. Test only the managed rename; leave SALES inventory and SQL policy alone.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d3072000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  paused = id(3),
  auditFixture = id(4)
const owner = id(10),
  admin = id(11),
  sales = id(12),
  viewer = id(13),
  inactive = id(14),
  editor = id(15),
  finance = id(16)
const legacy = '  ' + '💡'.repeat(100) + '  '
let fixture: TestDb
let db: Db

const seed = (name: string, tenantId = a, language = 'en') =>
  createManagedReplyTemplateInDb(db, tenantId, owner, {
    name,
    language,
    purpose: 'FIRST_REPLY',
    subject: 'Private {{buyer_name}}',
    body: ' Hello {{buyer_name}}.\nThank you. ',
  })
async function rename(tenantId: string, userId: string, templateId: string, expectedName: string, name: string) {
  const { renameManagedReplyTemplateInDb } = await import('@platform/db-repositories/reply-template-rename')
  return renameManagedReplyTemplateInDb(db, tenantId, userId, { templateId, expectedName, name })
}
// Same read permission and projection as #293. No HTTP request or contact information.
async function inventory(tenantId: string, userId: string) {
  return db.asTenant(
    { tenantId, userId, actor: 'MEMBER', readOnly: true },
    async (tx) =>
      (
        await tx.query(
          `SELECT id,name,purpose,language FROM reply_template WHERE tenant_id=$1
      AND app_member_can($1::uuid,'inquiry.reply','write') ORDER BY id LIMIT 51`,
          [tenantId],
        )
      ).rows,
  )
}
async function state(tenantId: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const templates = (
      await tx.query(
        `SELECT id,name,purpose,language,subject,body,created_by,created_at::text,updated_at::text,xmin::text AS revision
      FROM reply_template WHERE tenant_id=$1 ORDER BY id`,
        [tenantId],
      )
    ).rows
    const audits = (
      await tx.query(`SELECT actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY id`, [tenantId])
    ).rows
    const side = (
      await tx.query(
        `SELECT (SELECT count(*) FROM reply_draft WHERE tenant_id=$1)::int AS drafts,
       (SELECT count(*) FROM outbound_message WHERE tenant_id=$1)::int AS messages,
       (SELECT count(*) FROM event_outbox WHERE tenant_id=$1)::int AS events`,
        [tenantId],
      )
    ).rows
    return { templates, audits, side }
  })
}
const audit = (actor_id: string, target_id: string) => ({
  actor_type: 'USER',
  actor_id,
  action: 'reply_template.rename',
  target_type: 'REPLY_TEMPLATE',
  target_id,
  metadata: {},
})

beforeAll(async () => {
  // Use all migrations even under the package script's shortened range.
  fixture = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${a}','d3-rename-a','Merchant A','甲','CN','lighting','1.0','ACTIVE'),
      ('${b}','d3-rename-b','Merchant B','乙','CN','lighting','1.0','ONBOARDING'),
      ('${paused}','d3-rename-c','Merchant C','丙','CN','lighting','1.0','SUSPENDED'),
      ('${auditFixture}','d3-rename-d','Merchant D','丁','CN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, admin, sales, viewer, inactive, editor, finance].map((user, n) => `('${user}','manager-${n}@example.test','User ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${owner}','OWNER'),('${a}','${admin}','ADMIN'),('${a}','${sales}','SALES'),
      ('${a}','${viewer}','VIEWER'),('${a}','${inactive}','ADMIN'),('${a}','${editor}','EDITOR'),
      ('${a}','${finance}','FINANCE'),('${b}','${owner}','OWNER'),('${b}','${sales}','ADMIN'),
      ('${paused}','${owner}','OWNER'),('${auditFixture}','${owner}','OWNER');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    INSERT INTO reply_template(id,tenant_id,purpose,name,language,body,created_by) VALUES
      ('${id(30)}','${a}','OTHER','${legacy}','zh-TW','Legacy template','${owner}'),
      ('${id(32)}','${a}','OTHER','${legacy}','fr','Read control','${owner}'),
      ('${id(31)}','${paused}','OTHER','Paused','en','Suspended tenant','${owner}');
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D3: managed template rename with the exact inventory name as the edit baseline', () => {
  it('control: a genuine manager creation is visible to SALES alongside the old literal name, not to VIEWER', async () => {
    const item = await seed('Inventory control')
    const rows = await inventory(a, sales)
    expect(rows).toContainEqual(item)
    expect(rows).toContainEqual({ id: id(32), purpose: 'OTHER', name: legacy, language: 'fr' })
    expect(await inventory(a, viewer)).toStrictEqual([])
    expect((await state(a)).side).toStrictEqual([{ drafts: 0, messages: 0, events: 0 }])
  })

  it('changes only the name in one MEMBER transaction, returning inventory metadata and recording a single text-free audit', async () => {
    const item = await seed('Welcome')
    const before = await state(a)
    const trace = vi.spyOn(db, 'asTenant')
    const renamed = { ...item, name: 'Welcome back' }
    try {
      expect(await rename(a, admin, item.id, item.name, '  Welcome back  ')).toStrictEqual(renamed)
      expect(trace).toHaveBeenCalledTimes(1)
      expect(trace).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a, userId: admin, actor: 'MEMBER' }), expect.any(Function))
    } finally {
      trace.mockRestore()
    }
    const after = await state(a)
    const original = before.templates.find((row) => row.id === item.id)
    const current = after.templates.find((row) => row.id === item.id)
    expect(current).toStrictEqual({ ...original, name: renamed.name, updated_at: expect.any(String), revision: expect.any(String) })
    expect(after.templates).toHaveLength(before.templates.length)
    expect(after.audits).toHaveLength(before.audits.length + 1)
    expect(after.audits).toContainEqual(audit(admin, item.id))
    expect(after.side).toStrictEqual(before.side)
    expect(await inventory(a, sales)).toContainEqual(renamed)
    // Replaying the original request, even with its old expectedName, must not touch updated_at or xmin.
    expect(await rename(a, admin, item.id, item.name, ' Welcome back ')).toStrictEqual(renamed)
    expect(await state(a)).toStrictEqual(after)
    await expect(rename(a, admin, item.id, item.name, 'Stale edit')).rejects.toMatchObject({ code: 'conflict' })
    expect(await state(a)).toStrictEqual(after)
  })

  it('compares legacy names literally but counts trimmed Unicode code points on both sides', async () => {
    const before = await state(a)
    const target = '𠮷'.repeat(100)
    await expect(rename(a, owner, id(30), legacy.trim(), target)).rejects.toMatchObject({ code: 'conflict' })
    expect(await state(a)).toStrictEqual(before)
    expect(await rename(a, owner, id(30), legacy, ' ' + target + ' ')).toStrictEqual({ id: id(30), name: target, purpose: 'OTHER', language: 'zh-TW' })
  })

  it('a matching tenant/language name is a conflict without overwriting; other languages and tenants are independent', async () => {
    const item = await seed('Draft name')
    await seed('Occupied')
    await seed('Shared', a, 'fr')
    const other = await seed('Shared', b)
    const before = await state(a)
    const outside = await state(b)
    await expect(rename(a, owner, item.id, item.name, ' Occupied ')).rejects.toMatchObject({ code: 'conflict' })
    expect(await state(a)).toStrictEqual(before)
    expect(await rename(a, owner, item.id, item.name, 'Shared')).toStrictEqual({ ...item, name: 'Shared' })
    expect(await state(b)).toStrictEqual(outside)
    // The same user is a manager in onboarding B but a salesperson in A.
    expect(await rename(b, sales, other.id, other.name, 'Onboarding')).toStrictEqual({ ...other, name: 'Onboarding' })
    expect((await state(b)).audits).toContainEqual(audit(sales, other.id))
  })

  it('checks management scope even for no-ops; no membership, inactive accounts and suspended tenants cannot rename', async () => {
    const item = await seed('Policy')
    const before = await state(a)
    for (const user of [sales, viewer, finance, editor, inactive]) {
      await expect(rename(a, user, item.id, item.name, item.name)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(rename(a, user, item.id, item.name, 'Policy change')).rejects.toMatchObject({ code: 'forbidden' })
    }
    await expect(rename(b, admin, item.id, item.name, 'Other')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(rename(paused, owner, id(31), 'Paused', 'New')).rejects.toMatchObject({ code: 'forbidden' })
    expect(await state(a)).toStrictEqual(before)
  })

  it('returns not_found for missing and other-tenant records with neither tenant changed', async () => {
    const other = await seed('Elsewhere', b)
    const before = await state(a),
      outside = await state(b)
    for (const key of [other.id, id(999)]) {
      await expect(rename(a, owner, key, other.name, 'Updated')).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(await state(a)).toStrictEqual(before)
    expect(await state(b)).toStrictEqual(outside)
  })

  it('reports invalid_input for missing identifiers and invalid old or new names', async () => {
    const item = await seed('Validation')
    const before = await state(a)
    for (const [tenantId, userId, key] of [
      ['', owner, item.id],
      [a, '', item.id],
      [a, owner, ''],
    ] as const) {
      await expect(rename(tenantId, userId, key, item.name, 'Local')).rejects.toMatchObject({ code: 'invalid_input' })
    }
    for (const value of ['   ', '💡'.repeat(101), 'unrepresentable\u0000text', 'broken\ud800']) {
      await expect(rename(a, owner, item.id, item.name, value)).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(rename(a, owner, item.id, value, 'New')).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect(await state(a)).toStrictEqual(before)
  })

  it('two editors starting from the same name produce only one successful edit and one matching audit', async () => {
    const item = await seed('Initial')
    const results = await Promise.allSettled([rename(a, admin, item.id, item.name, 'Admin change'), rename(a, owner, item.id, item.name, 'Owner change')])
    expect(results.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: { code: 'conflict' } }])
    const winner = results[0]?.status === 'fulfilled' ? admin : owner
    const stored = await state(a)
    expect(stored.templates.find((r) => r.id === item.id)?.name).toBe(winner === admin ? 'Admin change' : 'Owner change')
    expect(stored.audits.filter((r) => r.target_id === item.id && r.action === 'reply_template.rename')).toStrictEqual([audit(winner, item.id)])
  })

  it('an unavailable audit write rolls back the rename, allowing the original request to succeed once on retry', async () => {
    const item = await seed('Before failure', auditFixture)
    const before = await state(auditFixture)
    const change = () => rename(auditFixture, owner, item.id, item.name, 'After recovery')
    await fixture.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT d3_fixture_rename_audit CHECK (tenant_id<>'${auditFixture}' OR action<>'reply_template.rename')`,
    )
    try {
      await expect(change()).rejects.toThrow()
      expect(await state(auditFixture)).toStrictEqual(before)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT d3_fixture_rename_audit')
    }
    expect(await change()).toStrictEqual({ ...item, name: 'After recovery' })
    const after = await state(auditFixture)
    expect(after.audits).toHaveLength(before.audits.length + 1)
    expect(after.audits).toContainEqual(audit(owner, item.id))
    expect(after.side).toStrictEqual(before.side)
  })
})
