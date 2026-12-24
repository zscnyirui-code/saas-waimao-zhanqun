// OPS:/dsar-workflow：商户成员提交的个人数据请求，在运营台接手、核验、导出、办结，商户看得到结果；只用 ops 档位角色与真实迁移。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { exportOpsDsarDataFromDb, mutateOpsDsarInDb, readOpsDsarFromDb } from '@/server/ops-dsar'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('server-only', () => ({}))

const id = (n: number) => `0d5a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER_TENANT, OWNER, OTHER, ADMIN, SUPPORT] = [1, 2, 11, 12, 21, 22].map(id) as [string, string, string, string, string, string]
const [ACCESS, ERASURE, FOREIGN] = [31, 32, 33].map(id) as [string, string, string]

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const admin = { staffId: ADMIN, email: 'admin@dsar.test' }
const act = (ticketId: string, body: Record<string, unknown>) => mutateOpsDsarInDb(db, { ...admin, ticketId, body })
const find = async (ticketId: string) => (await readOpsDsarFromDb(db, admin)).view.cases.find((c) => c.id === ticketId)

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, slug] of [
      [TENANT, 'dsar-a'],
      [OTHER_TENANT, 'dsar-b'],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [user, email] of [
      [OWNER, 'owner@dsar.test'],
      [OTHER, 'other-person@dsar.test'],
      [ADMIN, admin.email],
      [SUPPORT, 'support@dsar.test'],
    ]) {
      await tx.query(`INSERT INTO user_account(id, email, display_name, preferred_locale) VALUES ($1, $2, $2, 'en')`, [user, email])
    }
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN'), ($2, 'SUPPORT')`, [ADMIN, SUPPORT])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE')`, [
      TENANT,
      OWNER,
      OTHER_TENANT,
      OTHER,
    ])
  })
  // 和后台一样，由成员本人以 app_user 建工单
  const merchant = createEntryDb(tdb.appDriver, 'admin')
  for (const [ticket, tenantId, userId, kind] of [
    [ACCESS, TENANT, OWNER, 'lookup'],
    [ERASURE, TENANT, OWNER, 'erasure'],
    [FOREIGN, OTHER_TENANT, OTHER, 'lookup'],
  ] as const) {
    await merchant.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
         VALUES ($1, $2, 'DATA_SUBJECT_REQUEST', 'Data subject request', 'ADMIN', $3, $4::jsonb)`,
        [ticket, tenantId, userId, JSON.stringify({ kind, note: `note-${ticket.slice(-2)}` })],
      )
      await tx.query(`INSERT INTO ticket_message(tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'USER', $3, $4)`, [
        tenantId,
        ticket,
        userId,
        `message-${ticket.slice(-2)}`,
      ])
    })
  }
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

const merchantView = (ticket: string) =>
  createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER', readOnly: true }, async (tx) => ({
    ticket: (await tx.query<{ status: string }>('SELECT status FROM ticket WHERE id = $1', [ticket])).rows[0],
    request: (await tx.query<{ status: string; outcome_note: string }>('SELECT status, outcome_note FROM data_subject_request WHERE ticket_id = $1', [ticket]))
      .rows[0],
    replies: (await tx.query<{ body: string }>(`SELECT body FROM ticket_message WHERE ticket_id = $1 AND author_type = 'STAFF'`, [ticket])).rows,
  }))

describe('OPS /dsar-workflow live requests', () => {
  it('lists merchant requests, gates each step and gives the member a real file and a visible outcome', async () => {
    expect((await find(ACCESS))?.status).toBe('NEW')
    await expect(act(ACCESS, { action: 'verify', reason: 'called the member back' })).rejects.toMatchObject({ code: 'precondition_failed' })
    await act(ACCESS, { action: 'take', reason: 'taking this request' })
    const exportFile = () => exportOpsDsarDataFromDb(db, { ...admin, ticketId: ACCESS, reason: 'member asked for a copy' })
    await expect(exportFile()).rejects.toMatchObject({ code: 'precondition_failed' })
    await act(ACCESS, { action: 'verify', reason: 'called the member back' })
    const close = { action: 'close', outcome: 'COMPLETED', reason: 'file sent to verified email', reply: 'Your data file was emailed to you.' }
    await expect(act(ACCESS, close)).rejects.toMatchObject({ code: 'precondition_failed' })

    const file = await exportFile()
    expect(file).toContain('owner@dsar.test')
    expect(file).toContain('message-31')
    expect(file).not.toContain('other-person@dsar.test')
    expect(file).not.toContain('message-33')
    expect(file).not.toContain('token_hash')

    await act(ACCESS, close)
    expect(await merchantView(ACCESS)).toEqual({
      ticket: { status: 'RESOLVED' },
      request: { status: 'COMPLETED', outcome_note: close.reply },
      replies: [{ body: close.reply }],
    })
    const done = await find(ACCESS)
    expect(done?.steps.map((s) => s.action)).toEqual(['take', 'verify', 'export', 'close'])
    await expect(act(ACCESS, { action: 'note', reason: 'after closing it' })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('never records an erasure as done and tells the member nothing was deleted', async () => {
    await act(ERASURE, { action: 'take', reason: 'taking this request' })
    await act(ERASURE, { action: 'verify', reason: 'called the member back' })
    const body = { action: 'close', reason: 'cannot delete while retained', reply: 'We could not carry out the erasure.' }
    await expect(act(ERASURE, { ...body, outcome: 'COMPLETED' })).rejects.toMatchObject({ code: 'precondition_failed' })
    await act(ERASURE, { ...body, outcome: 'REJECTED' })
    const seen = await merchantView(ERASURE)
    expect(seen.request?.status).toBe('REJECTED')
    expect(seen.replies[0]?.body).toContain('No data has been deleted')
    expect(seen.replies[0]?.body).toContain('payment records at least 7 years')
  })

  it('shows a request the merchant files about a buyer and never records it as carried out', async () => {
    const ticket = id(34)
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
         VALUES ($1, $2, 'DATA_SUBJECT_REQUEST', 'Buyer data erasure request', 'ADMIN', $3, $4::jsonb)`,
        [ticket, TENANT, OWNER, JSON.stringify({ privacyContactId: id(99), action: 'erase' })],
      )
    })
    expect(await find(ticket)).toMatchObject({ source: 'BUYER_FILED', kind: 'ERASURE', status: 'NEW' })
    await act(ticket, { action: 'take', reason: 'taking this request' })
    const body = { action: 'close', reason: 'merchant told how to proceed', reply: 'The platform did not erase this buyer.' }
    await expect(act(ticket, { ...body, outcome: 'COMPLETED' })).rejects.toMatchObject({ code: 'precondition_failed' })
    await act(ticket, { ...body, outcome: 'REJECTED' })
    const seen = await merchantView(ticket)
    expect(seen.ticket?.status).toBe('RESOLVED')
    expect(seen.replies[0]?.body).toContain('No data has been deleted')
    expect((await find(ticket))?.status).toBe('REJECTED')
  })

  it('refuses writes from a role without the duty and hides contact details from it', async () => {
    const support = { staffId: SUPPORT, email: 'support@dsar.test' }
    await expect(mutateOpsDsarInDb(db, { ...support, ticketId: FOREIGN, body: { action: 'take', reason: 'taking this request' } })).rejects.toMatchObject({
      code: 'forbidden',
    })
    const { view } = await readOpsDsarFromDb(db, support)
    expect(JSON.stringify(view)).not.toContain('owner@dsar.test')
    expect(JSON.stringify(view)).not.toContain('note-33')
  })
})
