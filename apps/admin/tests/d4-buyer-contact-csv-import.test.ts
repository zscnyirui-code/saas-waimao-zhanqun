// D4-06 contract: a merchant imports synthetic contacts with provenance. Never contact a buyer, replace an existing record, or expose a CSV cell in an audit.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/crm/contacts/import/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const origin = 'https://merchant.example.test',
  url = origin + '/api/crm/contacts/import'
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})
const send = (raw: string, headers: HeadersInit = { origin, 'content-type': 'application/json' }, suffix = '') =>
  POST(new Request(url + suffix, { method: 'POST', headers, body: raw }))
const load = (csv: string, dataSource = 'Synthetic event roster') => send(JSON.stringify({ csv, dataSource }))
const email = 'demo-recipient@example.test',
  good = 'email\n' + email
async function fixture(role = 'OWNER', inactive = false) {
  const tenantId = randomUUID(),
    userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Merchant','商户','VN','lighting','1.0')",
      [tenantId, 'csv-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Merchant')", [userId, userId + '@example.test'])
    await tx.query(
      `INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,CASE WHEN $4::boolean THEN 'SUSPENDED' ELSE 'ACTIVE' END,CASE WHEN $4 THEN now() END)`,
      [tenantId, userId, role, inactive],
    )
  })
  const signIn = () => currentSession.mockResolvedValue({ tenantId, userId })
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const contacts = (
        await tx.query('SELECT id,email,name,source,data_source,created_by,created_at,updated_at FROM contact WHERE tenant_id=$1 ORDER BY email', [tenantId])
      ).rows
      const audit = (
        await tx.query('SELECT actor_type,actor_id,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action=$2 ORDER BY id', [
          tenantId,
          'contact.csv_import',
        ])
      ).rows
      const effects = (
        await tx.query(
          `SELECT (SELECT count(*) FROM workflow_run WHERE tenant_id=$1)::int AS workflows, (SELECT count(*) FROM notification WHERE tenant_id=$1)::int AS notices`,
          [tenantId],
        )
      ).rows
      return { contacts, audit, effects }
    })
  return { tenantId, userId, signIn, state }
}
const noEffects = [{ workflows: 0, notices: 0 }]
const empty = { contacts: [], audit: [], effects: noEffects }
describe('D4-06 POST /api/crm/contacts/import', () => {
  it('persists normalized contacts, source and adding member only in the session tenant; quoted CSV works and duplicates never replace the first value', async () => {
    const a = await fixture('ADMIN'),
      b = await fixture()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const tenantId of [a.tenantId, b.tenantId]) {
        await tx.query("INSERT INTO contact(tenant_id,email,name,source) VALUES($1,'existing@example.test','Existing','MANUAL')", [tenantId])
      }
      await tx.query("INSERT INTO contact(tenant_id,email,name,source) VALUES($1,$2,'Different merchant record','MANUAL')", [b.tenantId, email])
    })
    const before = await a.state(),
      other = await b.state()
    a.signIn()
    const csv =
      '\uFEFFname,email\r\n"Nguyen, ""An""", DEMO-RECIPIENT@EXAMPLE.TEST \r\nLater duplicate,demo-recipient@example.test\r\nReplacement,existing@example.test\r\n,second@example.test\r\n'
    const r = await load(csv, '  Workshop export  ')
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    expect(await r.json()).toEqual({ imported: 2, skipped: 2 })
    const first = await a.state()
    expect(first.contacts).toHaveLength(3)
    expect(first.contacts.find((x) => x.email === 'existing@example.test')).toEqual(before.contacts[0])
    expect(first.contacts.find((x) => x.email === email)).toMatchObject({
      name: 'Nguyen, "An"',
      source: 'IMPORT',
      data_source: 'Workshop export',
      created_by: a.userId,
    })
    expect(first.contacts.find((x) => x.email === 'second@example.test')).toMatchObject({
      name: null,
      source: 'IMPORT',
      data_source: 'Workshop export',
      created_by: a.userId,
    })
    expect(first.audit).toEqual([{ actor_type: 'USER', actor_id: a.userId, target_type: 'contact', target_id: null, metadata: { imported: 2, skipped: 2 } }])
    expect(first.effects).toEqual(noEffects)
    const replay = await load(csv, 'Other historical source')
    expect(await replay.json()).toEqual({ imported: 0, skipped: 4 })
    expect(await a.state()).toEqual(first)
    expect(await b.state()).toEqual(other)
  })
  it('validates the whole batch and provenance before storing anything; later bad records cannot leave a prefix imported', async () => {
    const a = await fixture()
    a.signIn()
    const bad = [
      ['email,name\ngood@example.test,Valid\nbad,Invalid', 'Src'],
      ['email,name\ngood@example.test,Valid\nanother@example.test,"unfinished', 'Src'],
      ['email,name\ngood@example.test,Valid\nanother@example.test,"closed"trailing', 'Src'],
      ['email,name\ngood@example.test,Valid\nunexpected@example.test,extra,col', 'Src'],
      ['email,email\nx@example.test,y@example.test', 'Src'],
      ['name\nNo email', 'Src'],
      ['email,phone\nx@example.test,+15550100', 'Src'],
      ['email,name\ngood@example.test,Valid\nblank@example.test,' + 'A'.repeat(201), 'Src'],
      ['email\n' + 'a'.repeat(321) + '@example.test', 'Src'],
      [good, ' \t '],
      [good, 'X'.repeat(301)],
    ]
    for (const [csv, dataSource] of bad) {
      const r = await load(csv ?? '', dataSource)
      expect(r.status).toBe(400)
      expect(await r.json()).toEqual({ code: 'invalid_input' })
    }
    expect(await a.state()).toEqual(empty)
  })
  it('enforces the row limit and real UTF‑8 byte limit, not JavaScript string length', async () => {
    const a = await fixture()
    a.signIn()
    const rows = Array.from({ length: 100 }, (_, i) => 'row-' + i + '@example.test')
    expect((await load(['email', ...rows, 'row-101@example.test'].join('\n'))).status).toBe(400)
    const wide = ['email,name', ...rows.map((x) => x + ',' + '灯'.repeat(200))].join('\n')
    const over64KiB = ' '.repeat(6000) + JSON.stringify({ csv: wide, dataSource: 'Source' })
    expect(over64KiB.length).toBeLessThan(65536)
    expect(new TextEncoder().encode(over64KiB).length).toBeGreaterThan(65536)
    expect((await send(over64KiB)).status).toBe(413)
    expect(await a.state()).toEqual(empty)
    const full = await load(['email', ...rows].join('\n'))
    expect(full.status).toBe(200)
    expect(await full.json()).toEqual({ imported: 100, skipped: 0 })
  })
  it('rejects unrelated origins, malformed JSON, extra fields, query overrides and unauthenticated calls without contacting the database', async () => {
    const a = await fixture(),
      body = JSON.stringify({ csv: good, dataSource: 'Src' })
    currentSession.mockResolvedValue(null)
    expect((await send(body)).status).toBe(401)
    a.signIn()
    for (const headers of [
      { 'content-type': 'application/json' },
      { origin: 'https://reader.example.test', 'content-type': 'application/json' },
    ] as HeadersInit[]) {
      expect((await send(body, headers)).status).toBe(403)
    }
    expect((await send(body, { origin, 'content-type': 'text/csv' })).status).toBe(415)
    expect((await send(body, undefined, '?tenantId=' + a.tenantId)).status).toBe(400)
    for (const raw of ['{', '{}', JSON.stringify({ csv: good, dataSource: null }), JSON.stringify({ csv: good, dataSource: 'src', tenantId: a.tenantId })]) {
      expect((await send(raw)).status).toBe(400)
    }
    expect(getDb).not.toHaveBeenCalled()
  })
  it('does not write under a suspended or read-only membership, another tenant’s actor, or a suspended tenant', async () => {
    const reader = await fixture('VIEWER'),
      suspended = await fixture('ADMIN', true),
      closed = await fixture(),
      other = await fixture()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status='SUSPENDED' WHERE id=$1", [closed.tenantId])
    })
    for (const f of [reader, suspended, closed]) {
      f.signIn()
      const r = await load(good)
      expect(r.status).toBe(403)
      expect(await r.json()).toEqual({ code: 'forbidden' })
      expect(await f.state()).toEqual(empty)
    }
    currentSession.mockResolvedValue({ tenantId: reader.tenantId, userId: other.userId })
    expect((await load(good)).status).toBe(403)
    expect(await reader.state()).toEqual(empty)
  })
  it('does not reveal bulk duplicate counts to a salesperson limited to their own inquiries', async () => {
    const sales = await fixture('SALES')
    sales.signIn()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only=true WHERE id=$1', [sales.tenantId])
      await tx.query("INSERT INTO contact(tenant_id,email,name,source) VALUES($1,$2,'Private','MANUAL')", [sales.tenantId, email])
    })
    const before = await sales.state()
    const denied = await load(good)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ code: 'forbidden' })
    expect(await sales.state()).toEqual(before)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only=false WHERE id=$1', [sales.tenantId])
    })
    const allowed = await load('email\nnew-sales@example.test')
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ imported: 1, skipped: 0 })
  })

  it('rolls back inserted rows on audit failure, without returning buyer data or database error text', async () => {
    const a = await fixture()
    a.signIn()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_d4_import_audit CHECK (tenant_id <> '${a.tenantId}'::uuid OR action <> 'contact.csv_import') NOT VALID`,
    )
    try {
      const r = await load(good)
      expect(r.status).toBe(503)
      expect(await r.json()).toEqual({ code: 'external_unavailable' })
      expect(await a.state()).toEqual(empty)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_d4_import_audit')
    }
  })
})
