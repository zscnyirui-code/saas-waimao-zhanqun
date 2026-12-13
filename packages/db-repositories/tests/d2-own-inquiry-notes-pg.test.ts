// D2-06/08, A2-02/06. Only synthetic internal notes; never call a sender or a real database.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listMemberInquiryTimelineInDb } from '@platform/db-repositories/inquiry-member-timeline'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d2060000-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  sales = id(10),
  owner = id(11),
  viewer = id(12)
const own = id(100),
  other = id(101),
  transfer = id(102),
  secondTenant = id(103),
  ordinary = id(104)
const body = `  SyntheticNoteOnly: 📦 确认样品\n@${owner}  `
const entry = '@platform/db-repositories/own-inquiry-notes'
type Input = { inquiryId: string; body: string; idempotencyKey: string }
type Note = { id: string; body: string; createdAtIso: string }
const input = (n: number, inquiryId = own): Input => ({ inquiryId, body, idempotencyKey: id(1000 + n) })
let fixture: TestDb
let db: Db

async function add(req: Input, user = sales, tenant = a, conn = db): Promise<Note> {
  const { addOwnInquiryNoteInDb } = await import(entry)
  return addOwnInquiryNoteInDb(conn, tenant, user, req)
}
async function read(noteId: string, inquiry = own, user = sales, tenant = a, conn = db): Promise<Note | null> {
  const { getOwnInquiryNoteInDb } = await import(entry)
  return getOwnInquiryNoteInDb(conn, tenant, user, inquiry, noteId)
}
const change = (sql: string) => fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform; ${sql}`)
const fresh = () => createEntryDb(fixture.appDriver, 'admin')
function observe(scopes: TenantCtx[]): Db {
  const conn = fresh()
  return {
    ...conn,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return conn.asTenant(ctx, fn)
    },
  }
}
async function state() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const events = (
      await tx.query<{
        id: string
        created_at: Date | string
      }>(`SELECT id,tenant_id,inquiry_id,type,actor_type,actor_id,payload,created_at,xmin::text AS version
      FROM inquiry_event ORDER BY id`)
    ).rows
    const audit = (await tx.query<{ id: string }>(`SELECT * FROM audit_log ORDER BY id`)).rows
    const side = (
      await tx.query(`SELECT
      ARRAY(SELECT (i.xmin::text, to_jsonb(i))::text FROM inquiry i ORDER BY id) AS inquiries,
      (SELECT count(*)::int FROM notification) AS notifications,
      (SELECT count(*)::int FROM notification_delivery) AS notices,
      (SELECT count(*)::int FROM reply_draft) AS drafts,
      (SELECT count(*)::int FROM outbound_message) AS messages,
      (SELECT count(*)::int FROM event_outbox) AS outbox,
      (SELECT count(*)::int FROM event_delivery) AS deliveries`)
    ).rows
    return { events, audit, side }
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  db = fresh()
  await change(`
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','notes-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','notes-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[sales, owner, viewer].map((user, n) => `('${user}','notes${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${a}','${sales}','SALES'),('${a}','${owner}','OWNER'),('${a}','${viewer}','VIEWER'),('${b}','${sales}','SALES');
    INSERT INTO inquiry(id,tenant_id,assignee_id,channel,message,buyer_email,is_test) VALUES
      ${[sales, sales, sales, sales, sales, viewer, owner, null, sales, sales]
        .map((user, n) => `('${id(100 + n)}','${n === 3 ? b : a}',${user ? `'${user}'` : 'NULL'},'WEB_FORM','Synthetic','buyer@example.test',${n === 8})`)
        .join(',')};
    UPDATE inquiry SET status='SPAM' WHERE id='${id(109)}';
    UPDATE inquiry SET first_replied_at=now() WHERE id='${other}';
    INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,actor_id,payload) VALUES
      ('${id(200)}','${a}','${ordinary}','NOTE','USER','${sales}','{"body":"Unversioned"}'),
      ('${id(201)}','${a}','${ordinary}','NOTE','SYSTEM',NULL,'{"note":"Synthetic summary"}');`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: both ordinary notes appear on the timeline and the viewer has only read permission', async () => {
  expect((await listMemberInquiryTimelineInDb(db, a, sales, ordinary)).map((e) => e.id).sort()).toEqual([id(200), id(201)])
  const result = await db.asTenant({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(`SELECT app_member_can($1,'inquiry.view','read') AS view, app_member_can($1,'inquiry.reply','write') AS reply`, [a]),
  )
  expect(result.rows).toStrictEqual([{ view: true, reply: false }])
  expect((await state()).side).toMatchObject([{ notifications: 0, notices: 0, drafts: 0, messages: 0, outbox: 0, deliveries: 0 }])
})

it('appends a single USER note and a text-free audit together; a fresh restricted reader can reopen it by timeline id', async () => {
  const scopes: TenantCtx[] = []
  const before = await state()
  const req = input(1, other)
  const note = await add(req, sales, a, observe(scopes))
  const after = await state()
  expect(after.events).toHaveLength(before.events.length + 1)
  const row = after.events.find((e) => e.id === note.id)
  expect(row).toMatchObject({ tenant_id: a, inquiry_id: other, type: 'NOTE', actor_type: 'USER', actor_id: sales })
  if (!row) throw new Error('missing note')
  expect(note).toStrictEqual({ id: row.id, body, createdAtIso: new Date(row.created_at).toISOString() })
  expect(after.audit).toHaveLength(before.audit.length + 1)
  const audit = after.audit.filter((l) => !before.audit.some((old) => old.id === l.id))
  expect(audit).toMatchObject([{ tenant_id: a, actor_type: 'USER', actor_id: sales }])
  for (const value of ['SyntheticNoteOnly', req.idempotencyKey]) expect(JSON.stringify(audit)).not.toContain(value)
  expect(after.side).toStrictEqual(before.side)
  const timeline = await listMemberInquiryTimelineInDb(db, a, viewer, other)
  expect(timeline).toStrictEqual([{ id: note.id, type: 'NOTE', createdAtIso: note.createdAtIso }])
  expect(await read(note.id, other, sales, a, observe(scopes))).toStrictEqual(note)
  expect(scopes).toMatchObject([
    { tenantId: a, userId: sales, actor: 'MEMBER' },
    { tenantId: a, userId: sales, actor: 'MEMBER', readOnly: true },
  ])
  expect(await state()).toStrictEqual(after)
})

it('keeps ordinary notes, missing ids, other event types and non-user entries out of the note reader', async () => {
  const note = await add(input(2, ordinary))
  await change(`
    INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,actor_id,payload)
    SELECT '${id(202)}',tenant_id,inquiry_id,'STATUS_CHANGE',actor_type,actor_id,payload FROM inquiry_event WHERE id='${note.id}';
    INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,payload)
    SELECT '${id(203)}',tenant_id,inquiry_id,type,'SYSTEM',payload FROM inquiry_event WHERE id='${note.id}';`)
  for (const n of [200, 201, 202, 203, 999]) expect(await read(id(n), ordinary)).toBeNull()
  expect(await read(note.id, ordinary)).toStrictEqual(note)
})

it('coalesces adapter retries without updates; a changed literal conflicts, but another inquiry, tenant or key is independent', async () => {
  // PGlite serializes adapter transactions; this does not assert native multi-session contention.
  const before = await state()
  const req = input(3)
  const [note, repeated] = await Promise.all([add(req), add(req, sales, a, fresh())])
  expect(repeated).toStrictEqual(note)
  const once = await state()
  expect(once.events).toHaveLength(before.events.length + 1)
  expect(once.audit).toHaveLength(before.audit.length + 1)
  expect(await add(req, sales, a, fresh())).toStrictEqual(note)
  await expect(add({ ...req, body: body.trim() })).rejects.toMatchObject({ code: 'conflict' })
  expect(await state()).toStrictEqual(once)
  const next = await add(input(4))
  const another = await add(input(3, other))
  const cross = await add(input(3, secondTenant), sales, b)
  expect(new Set([note.id, next.id, another.id, cross.id]).size).toBe(4)
  expect(await read(cross.id, secondTenant, sales, b)).toStrictEqual(cross)
  expect(await read(note.id, other)).toBeNull()
  expect(await read(note.id, secondTenant, sales, b)).toBeNull()
  expect(await read(note.id, own, sales, b)).toBeNull()
  expect(await read(cross.id, secondTenant)).toBeNull()
  const after = await state()
  expect(after.events).toHaveLength(before.events.length + 4)
  expect(after.audit).toHaveLength(before.audit.length + 4)
  expect(after.side).toStrictEqual(before.side)
})

it('rechecks current assignment, not broad team visibility; a handoff preserves shared notes but not writer identity', async () => {
  const req = input(5, transfer)
  const old = await add(req)
  expect(await read(old.id, transfer, owner)).toBeNull()
  await expect(add(req, owner)).rejects.toMatchObject({ code: 'forbidden' })
  await change(`UPDATE inquiry SET assignee_id='${owner}' WHERE id='${transfer}';`)
  const before = await state()
  expect(await read(old.id, transfer)).toBeNull()
  await expect(add(req)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await read(old.id, transfer, owner)).toStrictEqual(old)
  expect(await state()).toStrictEqual(before)
  const current = await add(req, owner)
  expect(current.id).not.toBe(old.id)
  expect(await add(req, owner)).toStrictEqual(current)
  expect(await read(old.id, transfer, owner)).toStrictEqual(old)
  expect(await read(current.id, transfer, owner)).toStrictEqual(current)
  const after = await state()
  expect(after.events).toHaveLength(before.events.length + 1)
  expect(after.audit).toHaveLength(before.audit.length + 1)
  expect(after.side).toStrictEqual(before.side)
})

it('denies writes for non-owned, absent, test, spam, unassigned or view-only inquiries', async () => {
  const before = await state()
  for (const [n, user, tenant] of [
    [105, viewer, a],
    [106, sales, a],
    [107, sales, a],
    [108, sales, a],
    [109, sales, a],
    [999, sales, a],
    [103, sales, a],
    [100, sales, b],
    [103, owner, b],
  ] as const)
    await expect(add(input(6, id(n)), user, tenant)).rejects.toMatchObject({ code: 'forbidden' })
  expect(await state()).toStrictEqual(before)
})

it('revalidates tenant, membership and dual permissions even for retries, and reflects restored access', async () => {
  const req = input(7, secondTenant)
  const note = await add(req, sales, b)
  const member = `WHERE tenant_id='${b}' AND user_id='${sales}'`
  for (const [suspend, restore] of [
    [`UPDATE membership SET role='VIEWER' ${member}`, `UPDATE membership SET role='SALES' ${member}`],
    [`UPDATE membership SET status='SUSPENDED',suspended_at=now() ${member}`, `UPDATE membership SET status='ACTIVE',suspended_at=NULL ${member}`],
    [`UPDATE tenant SET status='SUSPENDED' WHERE id='${b}'`, `UPDATE tenant SET status='ACTIVE' WHERE id='${b}'`],
  ] as const) {
    await change(suspend)
    try {
      const before = await state()
      await expect(read(note.id, secondTenant, sales, b)).rejects.toMatchObject({ code: 'forbidden' })
      await expect(add(req, sales, b)).rejects.toMatchObject({ code: 'forbidden' })
      expect(await state()).toStrictEqual(before)
    } finally {
      await change(restore)
    }
    expect(await read(note.id, secondTenant, sales, b)).toStrictEqual(note)
    expect(await add(req, sales, b)).toStrictEqual(note)
  }
})

it('excludes test inquiries and rechecks spam status even after the note was written', async () => {
  const req = input(8)
  const note = await add(req)
  // The test flag is immutable: seed a synthetic copy directly on the pre-existing test inquiry.
  await change(`INSERT INTO inquiry_event(id,tenant_id,inquiry_id,type,actor_type,actor_id,payload)
    SELECT '${id(204)}',tenant_id,'${id(108)}',type,actor_type,actor_id,payload FROM inquiry_event WHERE id='${note.id}';`)
  expect(await read(id(204), id(108))).toBeNull()
  await change(`UPDATE inquiry SET status='SPAM' WHERE id='${own}'`)
  try {
    const before = await state()
    expect(await read(note.id)).toBeNull()
    await expect(add(req)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await state()).toStrictEqual(before)
  } finally {
    await change(`UPDATE inquiry SET status='NEW' WHERE id='${own}'`)
  }
  expect(await read(note.id)).toStrictEqual(note)
})

it('rolls back a note on audit failure so the very same request can later commit exactly once', async () => {
  const before = await state()
  const req = input(9)
  await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT d2_fixture_notes_audit CHECK (tenant_id <> '${a}') NOT VALID`)
  try {
    await expect(add(req)).rejects.toThrow()
    expect(await state()).toStrictEqual(before)
  } finally {
    await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT d2_fixture_notes_audit')
  }
  const saved = await add(req)
  expect(await add(req)).toStrictEqual(saved)
  expect(await read(saved.id)).toStrictEqual(saved)
  const after = await state()
  expect(after.events).toHaveLength(before.events.length + 1)
  expect(after.audit).toHaveLength(before.audit.length + 1)
  expect(after.side).toStrictEqual(before.side)
})

it('validates UUIDs, nonblank literal text, code point length and opaque key bounds without partial writes', async () => {
  const before = await state()
  const req = input(10)
  for (const patch of [
    { inquiryId: 'bad' },
    { body: '\n   ' },
    { body: 'x'.repeat(20001) },
    { body: 'zero\0byte' },
    { body: '\uD800' },
    { idempotencyKey: 'x'.repeat(15) },
    { idempotencyKey: 'a'.repeat(129) },
    { idempotencyKey: 'invalid key here!' },
  ])
    await expect(add({ ...req, ...patch })).rejects.toMatchObject({ code: 'invalid_input' })
  for (const [event, inquiry, user, tenant] of [
    ['bad', own, sales, a],
    [id(200), 'bad', sales, a],
    [id(200), own, 'bad', a],
    [id(200), own, sales, 'bad'],
  ] as const)
    await expect(read(event, inquiry, user, tenant)).rejects.toMatchObject({ code: 'invalid_input' })
  expect(await state()).toStrictEqual(before)
  const long = '📦'.repeat(20000)
  for (const key of ['Ab._:-0123456789', 'x'.repeat(128)]) {
    const note = await add({ ...req, body: long, idempotencyKey: key })
    expect(note.body).toBe(long)
    expect(await read(note.id)).toStrictEqual(note)
  }
})
