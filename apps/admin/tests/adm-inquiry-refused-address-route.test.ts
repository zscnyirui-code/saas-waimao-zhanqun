// D3-10: sending a new reply to an address on the do-not-send list is refused by the database. The route names the reason
// (what the send buttons then say: adm-inquiry-refused-address-send.test.ts) and the draft stays.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'

const ORIGIN = 'https://admin.neutral-host.test'
const tenant = '45000000-0000-4000-8000-000000000010'
const user = '45000000-0000-4000-8000-000000000011'
const CASES = [
  ['HARD_BOUNCE', 'suppressed:hard_bounce'],
  ['COMPLAINT', 'suppressed:complaint'],
  ['MANUAL', 'suppressed:manual'],
] as const

describe('reply-send route for a listed address', () => {
  let tdb: TestDb
  const sql = <T>(text: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = { tenantId: tenant, userId: user }
    await sql(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${tenant}', 'listed', 'T', 'T', 'CN', 'ONBOARDING')`)
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ('${user}', 'o@t.example', 'O')`)
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${tenant}', '${user}', 'OWNER', 'ACTIVE')`)
  }, 120_000)
  afterAll(() => tdb.close())

  it.each(CASES)('%s: 409 with the reason, the draft stays', async (entry, reason) => {
    const email = `${entry.toLowerCase()}@x.example`
    const [inquiry] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ('${tenant}', 'MANUAL', '${email}', 'hi') RETURNING id`,
    )
    const [draft] = await sql<{ id: string }>(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
      VALUES ('${tenant}', '${inquiry?.id}', 'USER', 'en', 'Re: pumps', 'Hello', '${user}') RETURNING id`)
    await sql(
      `INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ('${tenant}', '${email}', '${entry}', ${entry === 'MANUAL' ? `'${user}'` : 'NULL'})`,
    )
    const res = await SEND(
      new Request(`${ORIGIN}/api/x`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ draftId: draft?.id, idempotencyKey: `listed-reply-key-${entry}` }),
      }),
      { params: Promise.resolve({ inquiryId: inquiry?.id ?? '' }) },
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'conflict', reason })
    expect(await sql(`SELECT status FROM reply_draft WHERE id = '${draft?.id}'`)).toEqual([{ status: 'DRAFT' }])
  })
})
