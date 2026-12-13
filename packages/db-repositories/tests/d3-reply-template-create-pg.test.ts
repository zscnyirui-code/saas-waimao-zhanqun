// Dot3 S2 · D3-07 / A2-02. The narrower OWNER/ADMIN rule belongs to this new shared-template entry only.
// The existing SALES SQL capability and metadata inventory are not being changed here.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d3071000-0000-4000-8000-${String(n).padStart(12, '0')}`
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
const original = {
  purpose: 'FIRST_REPLY',
  name: '  Welcome  ',
  language: 'zh-TW',
  subject: ' Greetings {{buyer_name}} ',
  body: ' Hello {{buyer_name}},\n\n  Thank you.  ',
}
type Template = { purpose: string; name: string; language: string; subject?: string | null; body: string }
let fixture: TestDb
let db: Db

async function create(tenantId: string, userId: string, input: Template) {
  const { createManagedReplyTemplateInDb } = await import('@platform/db-repositories/managed-reply-template')
  return createManagedReplyTemplateInDb(db, tenantId, userId, input)
}

// Use the existing inventory's permission and exact projection on the restricted connection, not HTTP.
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
async function stored(tenantId: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const templates = (await tx.query(`SELECT id,name,purpose,language,subject,body,created_by FROM reply_template WHERE tenant_id=$1 ORDER BY id`, [tenantId]))
      .rows
    const audits = (
      await tx.query(`SELECT actor_id,actor_type,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 ORDER BY id`, [tenantId])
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
  actor_id,
  actor_type: 'USER',
  action: 'reply_template.create',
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
      ('${a}','d3-create-a','Merchant A','甲','CN','lighting','1.0','ACTIVE'),
      ('${b}','d3-create-b','Merchant B','乙','CN','lighting','1.0','ONBOARDING'),
      ('${paused}','d3-create-c','Merchant C','丙','CN','lighting','1.0','SUSPENDED'),
      ('${auditFixture}','d3-create-d','Merchant D','丁','CN','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, admin, sales, viewer, inactive, editor, finance].map((user, n) => `('${user}','manager-${n}@example.test','User ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${owner}','OWNER'),('${a}','${admin}','ADMIN'),('${a}','${sales}','SALES'),
      ('${a}','${viewer}','VIEWER'),('${a}','${inactive}','ADMIN'),('${a}','${editor}','EDITOR'),
      ('${a}','${finance}','FINANCE'),('${b}','${owner}','OWNER'),('${b}','${sales}','ADMIN'),
      ('${paused}','${owner}','OWNER'),('${auditFixture}','${owner}','OWNER');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    INSERT INTO reply_template(id,tenant_id,name,purpose,language,body,created_by)
      VALUES ('${id(30)}','${a}','Existing','OTHER','en','Fixture only','${owner}');
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('D3: create a tenant shared reply template, without generating or sending mail', () => {
  it('control: SALES retains the existing reply permission and can list metadata; a viewer cannot', async () => {
    expect(await inventory(a, sales)).toContainEqual({ id: id(30), name: 'Existing', purpose: 'OTHER', language: 'en' })
    expect(await inventory(a, viewer)).toStrictEqual([])
    expect((await stored(a)).side).toStrictEqual([{ drafts: 0, messages: 0, events: 0 }])
  })

  it('persists the owner’s exact subject, literal variables and body but returns only the four inventory fields', async () => {
    const access = vi.spyOn(db, 'asTenant')
    const before = await stored(a)
    try {
      const created = await create(a, owner, original)
      expect(access).toHaveBeenCalledTimes(1)
      expect(access).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a, userId: owner, actor: 'MEMBER' }), expect.any(Function))
      expect(created).toStrictEqual({ id: expect.any(String), name: 'Welcome', purpose: 'FIRST_REPLY', language: 'zh-TW' })
      const after = await stored(a)
      expect(after.templates).toContainEqual({ ...created, body: original.body, subject: original.subject, created_by: owner })
      expect(after.templates).toHaveLength(before.templates.length + 1)
      expect(after.audits).toHaveLength(before.audits.length + 1)
      expect(after.audits).toContainEqual(audit(owner, created.id))
      expect(after.side).toStrictEqual(before.side)
      expect(await inventory(a, sales)).toContainEqual(created)
      expect(await inventory(b, sales)).not.toContainEqual(created)
    } finally {
      access.mockRestore()
    }
  })

  it('uses the current tenant membership: same person is SALES in A but ADMIN of onboarding B; no subject becomes NULL', async () => {
    const fields = { name: 'Samples', language: 'en', purpose: 'SAMPLE_CONFIRMATION', body: 'Samples {{buyer_name}}' }
    await expect(create(a, sales, fields)).rejects.toMatchObject({ code: 'forbidden' })
    const created = await create(b, sales, fields)
    const state = await stored(b)
    expect(state.templates).toContainEqual({ ...created, subject: null, body: fields.body, created_by: sales })
    expect(state.audits).toContainEqual(audit(sales, created.id))
    expect(await inventory(b, owner)).toContainEqual(created)
    expect(await inventory(a, sales)).not.toContainEqual(created)
  })

  it('denies non-managers, missing or suspended membership and suspended tenants without writes', async () => {
    for (const [tenant, user] of [
      [a, sales],
      [a, viewer],
      [a, editor],
      [a, finance],
      [a, inactive],
      [b, admin],
      [paused, owner],
    ] as const) {
      const before = await stored(tenant)
      await expect(create(tenant, user, { ...original, name: 'Unavailable' })).rejects.toMatchObject({ code: 'forbidden' })
      expect(await stored(tenant)).toStrictEqual(before)
    }
  })

  it('honors all 0540 purposes and PostgreSQL character limits including non-BMP characters', async () => {
    const fields = { purpose: 'QUOTE_FOLLOW_UP', name: '🪴'.repeat(100), language: 'eng-Latn-GB', subject: '🪴'.repeat(500), body: '🪴'.repeat(20000) }
    const created = await create(a, admin, fields)
    expect(created).toStrictEqual({ id: expect.any(String), purpose: fields.purpose, name: fields.name, language: fields.language })
    const state = await stored(a)
    expect(state.templates).toContainEqual({ ...fields, id: created.id, created_by: admin })
    expect(state.audits).toContainEqual(audit(admin, created.id))
  })

  it('rejects invalid purpose, language, blank text, oversized fields or unrepresentable text before storing anything', async () => {
    const before = await stored(a)
    const valid = { ...original, name: 'Validation' }
    for (const change of [
      { purpose: 'REMINDER' },
      { language: 'en_US' },
      { language: 'EN' },
      { name: '   ' },
      { name: 'a'.repeat(101) },
      { subject: 's'.repeat(501) },
      { body: ' \n\t ' },
      { body: 'b'.repeat(20001) },
      { subject: 'bad\u0000text' },
      { body: 'bad\ud800' },
    ]) {
      await expect(create(a, admin, { ...valid, ...change })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(create('', owner, valid)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(create(a, '', valid)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await stored(a)).toStrictEqual(before)
  })

  it('keeps the original row on a trimmed-name conflict even across purposes; another language or tenant is independent', async () => {
    const fields = { ...original, purpose: 'PAYMENT_REMINDER', name: 'Due', subject: null }
    const item = await create(a, admin, fields)
    const before = await stored(a)
    const error = await create(a, owner, { ...fields, name: ' Due ', purpose: 'OTHER', body: 'Replacement text' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'conflict' })
    expect(JSON.stringify(error)).not.toMatch(/Replacement text|buyer_name|reply_template_name_uq|23505/)
    expect(await stored(a)).toStrictEqual(before)
    expect(before.templates).toContainEqual({ ...item, subject: null, body: original.body, created_by: admin })
    const translated = await create(a, owner, { ...fields, language: 'fr' })
    const independent = await create(b, owner, fields)
    expect(new Set([item.id, translated.id, independent.id]).size).toBe(3)
    expect(await inventory(b, owner)).toContainEqual(independent)
  })

  it('two ordinary submissions of the same key yield one template and one audit, not an upsert', async () => {
    const entry = { ...original, name: 'Concurrent', purpose: 'OTHER' }
    const before = await stored(a)
    const pair = await Promise.allSettled([create(a, owner, entry), create(a, owner, entry)])
    expect(pair.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: { code: 'conflict' } }])
    const after = await stored(a)
    expect(after.templates).toHaveLength(before.templates.length + 1)
    expect(after.audits).toHaveLength(before.audits.length + 1)
    const found = after.templates.filter((row) => row.name === entry.name)
    expect(found).toHaveLength(1)
    expect(after.audits).toContainEqual(audit(owner, String(found[0]?.id)))
    expect(after.side).toStrictEqual(before.side)
  })

  it('rolls back the template if its audit cannot be written, then accepts the same request after recovery', async () => {
    const entry = { ...original, name: 'Retry' }
    const before = await stored(auditFixture)
    // Add a fixture-only check to our isolated DB, leaving all existing guards intact.
    await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT d3_fixture_audit_unavailable CHECK (tenant_id<>'${auditFixture}')`)
    try {
      await expect(create(auditFixture, owner, entry)).rejects.toThrow()
      expect(await stored(auditFixture)).toStrictEqual(before)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT d3_fixture_audit_unavailable')
    }
    const item = await create(auditFixture, owner, entry)
    const retry = await stored(auditFixture)
    expect(retry.templates).toStrictEqual([{ ...item, subject: entry.subject, body: entry.body, created_by: owner }])
    expect(retry.audits).toStrictEqual([audit(owner, item.id)])
    expect(retry.side).toStrictEqual(before.side)
  })
})
