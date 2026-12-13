// D3-07 / A2-02. Synthetic MEMBER sessions, full 0540 schema. No HTTP or provider.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'd3073000-0000-4000-8000-' + String(n).padStart(12, '0')
const a = id(1),
  b = id(2),
  paused = id(3)
const owner = id(10),
  admin = id(11),
  sales = id(12),
  viewer = id(13),
  editor = id(14),
  finance = id(15),
  inactive = id(16)
const original = { subject: '  Sample {{buyer_name}}  ', body: '  Hello {{buyer_name}}.\nWhich finish?  ' }
const revised = { subject: '  样品 📬  ', body: '  Thanks, {{buyer_name}}.\nPlease confirm {{finish}}.  ' }
const entry = '@platform/db-repositories/reply-template-content'
const action = 'reply_template.update_content'
type Text = { subject: string | null; body: string }
let fixture: TestDb
let db: Db

const seed = (name: string, tenant = a, fields: Text = original) =>
  createManagedReplyTemplateInDb(db, tenant, owner, { name, purpose: 'SAMPLE_CONFIRMATION', language: 'en', ...fields })
const edit = (templateId: string, from: Text = original, to: Text = revised) => ({ templateId, expectedSubject: from.subject, expectedBody: from.body, ...to })

async function read(key: string, user = owner, tenant = a, conn = db) {
  const { getManagedReplyTemplateContentInDb } = await import(entry)
  return getManagedReplyTemplateContentInDb(conn, tenant, user, key)
}
async function update(input: unknown, user = admin, tenant = a, conn = db) {
  const { updateManagedReplyTemplateContentInDb } = await import(entry)
  return updateManagedReplyTemplateContentInDb(conn, tenant, user, input)
}
function observe(scopes: TenantCtx[]): Db {
  return {
    ...db,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return db.asTenant(ctx, fn)
    },
  }
}

// The existing sales inventory's projection is checked independently of manager content.
async function inventory(userId = sales) {
  return db.asTenant(
    { tenantId: a, userId, actor: 'MEMBER', readOnly: true },
    async (tx) =>
      (
        await tx.query(
          `SELECT id,name,purpose,language FROM reply_template
       WHERE tenant_id=$1 AND app_member_can($1::uuid,'inquiry.reply','write') ORDER BY id LIMIT 51`,
          [a],
        )
      ).rows,
  )
}

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const templates = (
      await tx.query(
        `SELECT id,tenant_id,name,purpose,language,subject,body,created_by,created_at::text,updated_at::text,xmin::text AS revision
       FROM reply_template ORDER BY id`,
      )
    ).rows
    const logs = (await tx.query('SELECT tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log ORDER BY id')).rows
    const drafts = (await tx.query('SELECT xmin::text AS revision,to_jsonb(d) AS item FROM reply_draft d ORDER BY id')).rows
    const side = (
      await tx.query(`SELECT
      ARRAY(SELECT (i.xmin::text,to_jsonb(i))::text FROM inquiry i ORDER BY id) AS inquiries,
      ARRAY(SELECT to_jsonb(e)::text FROM inquiry_event e ORDER BY id) AS history,
      (SELECT count(first_replied_at)::int FROM inquiry) AS replies,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS events,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
    return { templates, logs, drafts, side }
  })
}

async function expectChange(before: Awaited<ReturnType<typeof snapshot>>, key: string, actor: string, text: Text, tenant = a) {
  const after = await snapshot()
  const row = before.templates.find((t) => t.id === key)
  expect(row).toMatchObject({ tenant_id: tenant })
  expect(after.templates).toStrictEqual(
    before.templates.map((t) => (t.id === key ? { ...t, ...text, updated_at: expect.any(String), revision: expect.any(String) } : t)),
  )
  expect(after.templates.find((t) => t.id === key)?.revision).not.toBe(row?.revision)
  expect(after.logs).toHaveLength(before.logs.length + 1)
  expect(after.logs).toEqual(
    expect.arrayContaining([
      ...before.logs,
      {
        tenant_id: tenant,
        actor_type: 'USER',
        actor_id: actor,
        action,
        target_type: 'REPLY_TEMPLATE',
        target_id: key,
        metadata: {},
      },
    ]),
  )
  expect(after.drafts).toStrictEqual(before.drafts)
  expect(after.side).toStrictEqual(before.side)
  return after
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${a}','d3-content-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE'),
      ('${b}','d3-content-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING'),
      ('${paused}','d3-content-c','Synthetic C','丙','CN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[owner, admin, sales, viewer, editor, finance, inactive].map((user, n) => `('${user}','content${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${owner}','OWNER'),('${a}','${admin}','ADMIN'),('${a}','${sales}','SALES'),
      ('${a}','${viewer}','VIEWER'),('${a}','${editor}','EDITOR'),('${a}','${finance}','FINANCE'),
      ('${a}','${inactive}','ADMIN'),('${b}','${owner}','OWNER'),('${b}','${sales}','ADMIN'),('${paused}','${owner}','OWNER');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE user_id='${inactive}';
    INSERT INTO reply_template(id,tenant_id,name,purpose,language,body) VALUES ('${id(40)}','${paused}','Paused','OTHER','en','Frozen');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email) VALUES ('${id(50)}','${a}','${sales}','WEB_FORM','Samples','buyer@example.test');`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: creation and rename preserve the literal text; SALES has inventory permission, VIEWER does not', async () => {
  const item = await seed('Control')
  const renamed = await renameManagedReplyTemplateInDb(db, a, admin, { templateId: item.id, expectedName: item.name, name: 'Control renamed' })
  expect(await inventory()).toContainEqual({ ...item, name: renamed.name })
  expect(await inventory(viewer)).toStrictEqual([])
  const stored = await snapshot()
  expect(stored.templates).toContainEqual(expect.objectContaining({ ...renamed, ...original, created_by: owner }))
  expect(stored.side).toMatchObject([{ replies: 0, messages: 0, events: 0, deliveries: 0 }])
})

it('reads only the content of a known template in a read-only MEMBER session, with no audit or row changes', async () => {
  const { id: key } = await seed('Read')
  const scopes: TenantCtx[] = []
  const before = await snapshot()
  expect(await read(key, admin, a, observe(scopes))).toStrictEqual({ id: key, ...original })
  expect(scopes).toMatchObject([{ tenantId: a, userId: admin, actor: 'MEMBER', readOnly: true }])
  expect(await snapshot()).toStrictEqual(before)
})

it('changes one row in one MEMBER transaction; a previously saved bilingual sales draft stays frozen and unsent', async () => {
  const item = await seed('Saved sample')
  await db.asTenant({ tenantId: a, userId: sales, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO reply_draft(tenant_id,inquiry_id,template_id,author_type,tone,language,subject,body,translation,translation_locale,pending_fields,created_by)
       SELECT tenant_id,$1,id,'USER','DETAILED',language,subject,body || ' My note.','样品待确认','zh-CN',$2::jsonb,$3
       FROM reply_template WHERE tenant_id=$4 AND id=$5`,
      [id(50), JSON.stringify([{ key: 'finish', kind: 'OTHER', label: 'Finish' }]), sales, a, item.id],
    ),
  )
  const before = await snapshot()
  expect(before.drafts).toMatchObject([
    {
      revision: expect.any(String),
      item: {
        template_id: item.id,
        subject: original.subject,
        body: original.body + ' My note.',
        translation: '样品待确认',
        status: 'DRAFT',
        sent_at: null,
      },
    },
  ])
  const visible = await inventory()
  expect(visible).toContainEqual(item)
  const scopes: TenantCtx[] = []
  expect(await update(edit(item.id), admin, a, observe(scopes))).toStrictEqual({ id: item.id, ...revised })
  expect(scopes).toMatchObject([{ tenantId: a, userId: admin, actor: 'MEMBER' }])
  await expectChange(before, item.id, admin, revised)
  expect(await read(item.id, owner, a, createEntryDb(fixture.appDriver, 'admin'))).toStrictEqual({ id: item.id, ...revised })
  expect(await inventory()).toStrictEqual(visible)
})

it('keeps null and empty subjects distinct; stale same-target requests conflict before a matched no-op', async () => {
  const absent = { subject: null, body: original.body }
  const empty = { subject: '', body: original.body }
  const { id: key } = await seed('Subject', a, absent)
  expect(await read(key)).toStrictEqual({ id: key, ...absent })
  const before = await snapshot()
  await expect(update(edit(key, empty, absent))).rejects.toMatchObject({ code: 'conflict' })
  expect(await snapshot()).toStrictEqual(before)
  expect(await update(edit(key, absent, empty), owner)).toStrictEqual({ id: key, ...empty })
  const changed = await expectChange(before, key, owner, empty)
  expect(await read(key)).toStrictEqual({ id: key, ...empty })
  await expect(update(edit(key, absent, empty))).rejects.toMatchObject({ code: 'conflict' })
  expect(await update(edit(key, empty, empty))).toStrictEqual({ id: key, ...empty })
  expect(await snapshot()).toStrictEqual(changed)
  expect(await update(edit(key, empty, absent))).toStrictEqual({ id: key, ...absent })
  await expectChange(changed, key, admin, absent)
})

it('both expected values are exact, including surrounding spaces; a body-only edit is persisted', async () => {
  const { id: key } = await seed('Literal')
  const before = await snapshot()
  for (const stale of [{ subject: original.subject.trim() }, { body: original.body.trim() }]) {
    await expect(update(edit(key, { ...original, ...stale }))).rejects.toMatchObject({ code: 'conflict' })
  }
  expect(await snapshot()).toStrictEqual(before)
  const bodyOnly = { ...original, body: revised.body }
  expect(await update(edit(key, original, bodyOnly))).toStrictEqual({ id: key, ...bodyOnly })
  await expectChange(before, key, admin, bodyOnly)
})

it('uses the current tenant role even for no-ops; active SALES in A can manage only onboarding B as ADMIN', async () => {
  const item = await seed('Roles')
  const other = await seed('Roles', b)
  const before = await snapshot()
  for (const [tenant, user, key] of [
    ...[sales, viewer, finance, editor, inactive].map((u) => [a, u, item.id] as const),
    [b, admin, other.id],
    [paused, owner, id(40)],
  ] as const) {
    await expect(read(key, user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
    const old = tenant === paused ? { subject: null, body: 'Frozen' } : original
    for (const target of [old, revised]) await expect(update(edit(key, old, target), user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
  }
  expect(await snapshot()).toStrictEqual(before)
  expect(await read(other.id, sales, b)).toStrictEqual({ id: other.id, ...original })
  expect(await update(edit(other.id), sales, b)).toStrictEqual({ id: other.id, ...revised })
  await expectChange(before, other.id, sales, revised, b)
})

it('a manager gets not_found for missing and out-of-tenant templates, without changes in either tenant', async () => {
  const other = await seed('Separate', b)
  const before = await snapshot()
  for (const key of [other.id, id(999)]) {
    await expect(read(key)).rejects.toMatchObject({ code: 'not_found' })
    await expect(update(edit(key))).rejects.toMatchObject({ code: 'not_found' })
  }
  expect(await snapshot()).toStrictEqual(before)
})

it('accepts exactly 500/20000 Unicode code points for both new and expected text', async () => {
  const { id: key } = await seed('Size')
  const limit = { subject: '💡'.repeat(500), body: '𠮷'.repeat(20000) }
  expect(await update(edit(key, original, limit))).toStrictEqual({ id: key, ...limit })
  expect(await read(key)).toStrictEqual({ id: key, ...limit })
  expect(await update(edit(key, limit, original))).toStrictEqual({ id: key, ...original })
})

it('rejects incomplete edits, invalid IDs, blank bodies, oversized or unrepresentable old and new text without writes', async () => {
  const { id: key } = await seed('Invalid')
  const before = await snapshot()
  for (const [tenant, user, target] of [
    ['', owner, key],
    [a, '', key],
    [a, admin, ''],
  ] as const) {
    await expect(read(target, user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(update(edit(target), user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
  }
  for (const field of ['subject', 'expectedSubject', 'body', 'expectedBody']) {
    const max = field.toLowerCase().endsWith('subject') ? 500 : 20000
    for (const bad of [undefined, '📦'.repeat(max + 1), 'bad\u0000text', 'bad\ud800']) {
      await expect(update({ ...edit(key), [field]: bad })).rejects.toMatchObject({ code: 'invalid_input' })
    }
  }
  for (const body of [null, '', ' \n\t ']) await expect(update({ ...edit(key), body })).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await snapshot()).toStrictEqual(before)
})

it('allows only one winning edit from a shared baseline and one corresponding audit', async () => {
  // PGlite serializes adapter calls; this is not a native multi-connection test.
  const { id: key } = await seed('Concurrent')
  const before = await snapshot()
  const alternate = { ...original, body: 'Other edit' }
  const results = await Promise.allSettled([update(edit(key), admin), update(edit(key, original, alternate), owner)])
  expect(results.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: { code: 'conflict' } }])
  const won = results[0]?.status === 'fulfilled'
  const target = won ? revised : alternate
  expect(results.filter((r) => r.status === 'fulfilled')).toStrictEqual([{ status: 'fulfilled', value: { id: key, ...target } }])
  await expectChange(before, key, won ? admin : owner, target)
})

it('a fixture audit failure rolls back the edit; retry with the original baseline succeeds once', async () => {
  const { id: key } = await seed('Audit')
  const before = await snapshot()
  await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT d3_content_fixture CHECK (target_id <> '${key}' OR action <> '${action}')`)
  try {
    await expect(update(edit(key))).rejects.toMatchObject({ code: 'internal' })
    expect(await snapshot()).toStrictEqual(before)
  } finally {
    await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT d3_content_fixture')
  }
  expect(await update(edit(key))).toStrictEqual({ id: key, ...revised })
  await expectChange(before, key, admin, revised)
})
