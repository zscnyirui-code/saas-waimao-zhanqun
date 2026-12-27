// Batch 30: a portability request by the workspace owner takes the workspace's records with it, never another workspace's
// and never a secret; anyone else still gets only what is about themselves; CSV is really CSV. Staff never receive the
// workspace's records, erasing a buyer removes the stored files that hold them, and a workspace too large for one file is
// refused.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { exportOpsDsarDataFromDb, mutateOpsDsarInDb } from '../src/server/ops-dsar'

const id = (n: number) => `13000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER, OWNER, COLLEAGUE, STAFF] = [id(1), id(2), id(11), id(12), id(21)] as const
const tickets = { owner: id(31), ownerCsv: id(32), colleague: id(33), access: id(34), grows: id(35), refused: id(36) }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const sql = async (text: string, values: unknown[] = []) =>
  (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, values)
    })
  ).rows
const base = { staffId: STAFF, email: 'admin@b30.test' }
const file = (ticketId: string) => exportOpsDsarDataFromDb(db, { ...base, ticketId, reason: 'handling this request' })
const act = (ticketId: string, body: Record<string, unknown>) =>
  mutateOpsDsarInDb(db, { ...base, ticketId, body: { ...body, reason: 'handling this request' } })
const close = (ticketId: string, outcome = 'COMPLETED') => act(ticketId, { action: 'close', outcome, reply: 'this is our answer' })
const stored = async (ticketId: string) =>
  (await sql('SELECT content, holds_workspace FROM dsar_export_file WHERE ticket_id = $1::uuid', [ticketId]))[0] as
    | { content: string; holds_workspace: boolean }
    | undefined
/** generates the staff copy, closes the request and reads back the member's file */
const closed = async (ticketId: string) => {
  await file(ticketId)
  await close(ticketId)
  return (await stored(ticketId))?.content ?? ''
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await sql(`INSERT INTO user_account(id, email, display_name) VALUES ($1,'o@b30.test','O'), ($2,'c@b30.test','C'), ($3,'admin@b30.test','Admin')`, [
    OWNER,
    COLLEAGUE,
    STAFF,
  ])
  await sql(`INSERT INTO staff_account(user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
  for (const [tenant, slug, mark] of [
    [TENANT, 'b30-a', 'MINE'],
    [OTHER, 'b30-b', 'THEIRS'],
  ] as const) {
    await sql(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
    await sql(`INSERT INTO product(tenant_id, sku, name_zh, slug) VALUES ($1, $2::text, '=1+1', $2::text)`, [tenant, `${mark}-SKU`.toLowerCase()])
    await sql(`INSERT INTO contact(tenant_id, name, email, source) VALUES ($1, $2::text, $3, 'MANUAL')`, [
      tenant,
      `${mark} buyer`,
      `${mark.toLowerCase()}@buyer.test`,
    ])
  }
  await sql(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1,$2,'OWNER'), ($1,$3,'ADMIN')`, [TENANT, OWNER, COLLEAGUE])
  const [inquiry] = await sql(
    `INSERT INTO inquiry(tenant_id, channel, buyer_email, subject, message) VALUES ($1,'MANUAL','mine@buyer.test','Lamps','How much?')
     RETURNING id::text AS id`,
    [TENANT],
  )
  const [draft] = await sql(
    "INSERT INTO reply_draft(tenant_id, inquiry_id, author_type, language, body) VALUES ($1,$2,'USER','en','Our reply') RETURNING id::text AS id",
    [TENANT, inquiry?.id],
  )
  await sql(
    `INSERT INTO outbound_message(tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key,
       approved_by, approved_at, reply_draft_id)
     VALUES ($1,$2,'REPLY','sales@in.b30.test','mine@buyer.test','Re: Lamps','Our reply','b30-reply-0000000001',$3,now(),$4)`,
    [TENANT, inquiry?.id, OWNER, draft?.id],
  )
  await sql(
    `INSERT INTO inbound_message(tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text)
     VALUES ($1,$2,'provider-secret-id','mine@buyer.test','Re: Lamps','Buyer answer')`,
    [TENANT, inquiry?.id],
  )
  for (const [ticket, by, context] of [
    [tickets.owner, OWNER, '{"kind":"portability","exportFormat":"json"}'],
    [tickets.ownerCsv, OWNER, '{"kind":"portability","exportFormat":"csv"}'],
    [tickets.colleague, COLLEAGUE, '{"kind":"portability","exportFormat":"json"}'],
    [tickets.access, OWNER, '{"kind":"lookup"}'],
    [tickets.grows, OWNER, '{"kind":"portability","exportFormat":"json"}'],
    [tickets.refused, OWNER, '{"kind":"portability","exportFormat":"json"}'],
  ]) {
    await sql(
      `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1,$2,'DATA_SUBJECT_REQUEST','Data subject request','ADMIN',$3,$4::jsonb)`,
      [ticket, TENANT, by, context],
    )
    const staff = { staffId: STAFF, email: 'admin@b30.test', ticketId: ticket as string }
    for (const action of ['take', 'verify']) await mutateOpsDsarInDb(db, { ...staff, body: { action, reason: 'handling this request' } })
  }
}, 120_000)
afterAll(async () => tdb.close())

describe('batch 30 · the export of a workspace', () => {
  it('gives staff the member records only', async () => {
    const out = await file(tickets.owner)
    const { data, scope } = JSON.parse(out) as { data: Record<string, unknown>; scope: string }
    expect(data.account).toBeDefined()
    for (const section of ['company', 'products', 'customers', 'inquiries', 'mailSent', 'mailReceived']) expect(data[section]).toBeUndefined()
    expect(out).not.toMatch(/buyer\.test|mine-sku|Our reply/)
    expect(scope).toContain('not in this copy')
  })

  it('stores the workspace records for the owner, and only that workspace', async () => {
    const out = await closed(tickets.owner)
    const { data } = JSON.parse(out) as { data: Record<string, Record<string, unknown>[]> }
    expect(data.company?.[0]?.legal_name).toBe('b30-a')
    expect(data.products?.map((p) => p.sku)).toEqual(['mine-sku'])
    expect(data.customers?.map((c) => c.email)).toEqual(['mine@buyer.test'])
    expect(data.mailSent?.[0]).toMatchObject({ direction: 'outbound', subject: 'Re: Lamps', text: 'Our reply' })
    expect(data.mailReceived?.[0]).toMatchObject({ direction: 'inbound', subject: 'Re: Lamps', text: 'Buyer answer' })
    for (const section of ['facts', 'quotes', 'quoteLines', 'paymentRequests', 'sitePages']) expect(data[section]).toEqual([])
    expect(out).not.toMatch(/THEIRS|theirs|token_hash|reply_token|checkout_url|provider-secret-id|idempotency/)
    expect((await stored(tickets.owner))?.holds_workspace).toBe(true)
    const [closing] = await sql("SELECT metadata FROM audit_log WHERE target_id = $1::uuid AND action = 'privacy.request.close'", [tickets.owner])
    expect(closing?.metadata).toMatchObject({ outcome: 'COMPLETED', holdsWorkspace: true, records: { products: 1, customers: 1 } })
  })

  it('is real CSV when CSV was asked for, with formulas defused', async () => {
    const out = await closed(tickets.ownerCsv)
    expect(out.split('\r\n')[0]).toBe('section,record,field,value')
    expect(out).toContain("products,1,name_zh,'=1+1")
    expect(out).toContain('customers,1,email,mine@buyer.test')
  })

  it.each(['colleague', 'access'] as const)('gives a %s request the member records only', async (kind) => {
    const { data } = JSON.parse(await closed(tickets[kind])) as { data: Record<string, unknown> }
    expect(data.account).toBeDefined()
    expect(data.products).toBeUndefined()
    expect(data.customers).toBeUndefined()
    expect((await stored(tickets[kind]))?.holds_workspace).toBe(false)
  })

  it('removes the stored workspace files when a buyer is erased, and says so', async () => {
    const [contact] = await sql("SELECT id::text AS id FROM contact WHERE email = 'mine@buyer.test'")
    const erasure = id(41)
    await sql(
      `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1,$2,'DATA_SUBJECT_REQUEST','d','ADMIN',$3,$4::jsonb)`,
      [erasure, TENANT, OWNER, JSON.stringify({ privacyContactId: contact?.id, action: 'erase' })],
    )
    await act(erasure, { action: 'take' })
    await act(erasure, { action: 'verify' })
    await act(erasure, { action: 'erase', reply: 'the data has been deleted' })
    expect(await stored(tickets.owner)).toBeUndefined()
    expect(await stored(tickets.ownerCsv)).toBeUndefined()
    expect(await stored(tickets.colleague)).toBeDefined()
    const replies = await sql('SELECT body FROM ticket_message WHERE ticket_id = $1::uuid', [erasure])
    expect(replies.map((r) => r.body).join()).toContain('工作区数据文件: 2')
  })

  it('refuses a workspace too large for one file, to staff and to the member', async () => {
    await file(tickets.grows)
    const [inquiry] = await sql("INSERT INTO inquiry(tenant_id, channel, subject, message) VALUES ($1,'MANUAL','bulk','bulk') RETURNING id::text AS id", [
      TENANT,
    ])
    await sql(
      `INSERT INTO inbound_message(tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text)
       SELECT $1, $2, 'bulk-' || n, 'bulk@buyer.test', 'bulk', repeat('x', 50000) FROM generate_series(1, 520) n`,
      [TENANT, inquiry?.id],
    )
    await expect(file(tickets.refused)).rejects.toThrow('workspace export too large')
    await expect(close(tickets.grows)).rejects.toThrow('workspace export too large')
    expect(await stored(tickets.grows)).toBeUndefined()
    await close(tickets.grows, 'REJECTED')
    const replies = await sql("SELECT body FROM ticket_message WHERE ticket_id = $1::uuid AND author_type = 'STAFF'", [tickets.grows])
    expect(replies[0]?.body).toContain('放不进一个下载文件')
  })
})
