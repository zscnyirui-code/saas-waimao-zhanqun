// A removed member gets no more copies of buyer mail: not for a later answer, not for a copy still waiting to be sent.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requeueDelivery } from '@/server/inquiry-actions'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `50100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, SALES, ADMIN, OWNER_B] = [uid(1), uid(2), uid(3), uid(4), uid(5), uid(6)]

describe('buyer mail after a member is removed', () => {
  let tdb: TestDb
  let n = 100

  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  /** History written directly; who may send a reply is not what is under test. */
  const history = (table: string, sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql, params)
      await tx.query('RESET ROLE')
      await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })

  /** An inquiry the sales member answered last, with its own reply address */
  const answered = async (tenant: string, assignee: string | null) => {
    n += 1
    const [inquiry, token] = [uid(n), String(n).padStart(32, '0')]
    await rows(`INSERT INTO inquiry (id, tenant_id, channel, message, assignee_id) VALUES ($1, $2, 'WEB_FORM', 'm', $3)`, [inquiry, tenant, assignee])
    await rows('INSERT INTO inquiry_reply_address (tenant_id, inquiry_id, token) VALUES ($1, $2, $3)', [tenant, inquiry, token])
    await history(
      'reply_draft',
      `INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, subject, body, created_by)
       VALUES ($1, $2, $3, 'USER', 'en', 's', 'b', $4)`,
      [uid(n + 1000), tenant, inquiry, SALES],
    )
    await history(
      'outbound_message',
      `INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at, reply_draft_id)
       VALUES ($1, $2, 'REPLY', 'no-reply@mail.test', 'buyer@b.test', 's', 'b', $3, $4, now(), $5)`,
      [tenant, inquiry, `reply-history-${n}`, SALES, uid(n + 1000)],
    )
    return token
  }
  const buyerWrites = async (token: string, emailId: string) =>
    (
      await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: uid(0) }, (tx) =>
        tx.query<{ to_email: string | null; copy_id: string | null }>(
          `SELECT * FROM d3_store_inbound_mail($1, $2, 'buyer@b.test', 'Re', 'We take 500', '[]'::jsonb, false, false, 'no-reply@mail.test', 'Buyer reply', 'copy', 'resend')`,
          [token, emailId],
        ),
      )
    ).rows[0]
  const salesMembership = (status: 'ACTIVE' | 'SUSPENDED') =>
    rows(`UPDATE membership SET status = $2, suspended_at = CASE WHEN $2 = 'SUSPENDED' THEN now() END WHERE tenant_id = $1 AND user_id = $3`, [
      A,
      status,
      SALES,
    ])

  beforeAll(async () => {
    tdb = await createTestDb()
    await rows(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, 'in-a', 'A Co', '甲', 'CN'), ($2, 'in-b', 'B Co', '乙', 'CN')`,
      [A, B],
    )
    await rows(
      `INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@a.test', 'o'), ($2, 'sales@a.test', 's'), ($3, 'admin@a.test', 'a'), ($4, 'owner@b.test', 'b')`,
      [OWNER, SALES, ADMIN, OWNER_B],
    )
    await rows(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $3, 'OWNER', 'ACTIVE'), ($1, $4, 'SALES', 'ACTIVE'),
         ($1, $5, 'ADMIN', 'ACTIVE'), ($2, $6, 'OWNER', 'ACTIVE'), ($2, $4, 'SALES', 'ACTIVE')`,
      [A, B, OWNER, SALES, ADMIN, OWNER_B],
    )
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  }, 60_000)

  it('goes to the last replier while a member, then to the active assignee, then to the owner', async () => {
    expect((await buyerWrites(await answered(A, ADMIN), 'e-1'))?.to_email).toBe('sales@a.test')
    const [handedOver, unassigned, theirs] = [await answered(A, ADMIN), await answered(A, SALES), await answered(B, OWNER_B)]
    await salesMembership('SUSPENDED')
    expect((await buyerWrites(handedOver, 'e-2'))?.to_email).toBe('admin@a.test')
    expect((await buyerWrites(unassigned, 'e-3'))?.to_email).toBe('owner@a.test')
    // still a member of the other workspace
    expect((await buyerWrites(theirs, 'e-4'))?.to_email).toBe('sales@a.test')
    await salesMembership('ACTIVE')
  })

  it('a copy still waiting when the member is removed goes to someone else instead', async () => {
    const [mine, theirs] = [await answered(A, ADMIN), await answered(B, OWNER_B)]
    const [first, other] = [await buyerWrites(mine, 'e-5'), await buyerWrites(theirs, 'e-6')]
    expect(first?.to_email).toBe('sales@a.test')
    await salesMembership('SUSPENDED')
    const again = await buyerWrites(mine, 'e-5')
    expect(again?.to_email).toBe('admin@a.test')
    expect(again?.copy_id).not.toBe(first?.copy_id)
    expect((await rows<{ status: string }>('SELECT status FROM outbound_message WHERE id = $1', [first?.copy_id]))[0]?.status).toBe('SUPPRESSED')
    expect((await buyerWrites(mine, 'e-5'))?.copy_id).toBe(again?.copy_id)
    expect(await buyerWrites(theirs, 'e-6')).toEqual(other)
    await salesMembership('ACTIVE')
  })

  it('leaves an address the owner set, even a removed member’s', async () => {
    const token = await answered(A, ADMIN)
    await rows(`INSERT INTO inquiry_setting (tenant_id, reply_to_email) VALUES ($1, 'sales@a.test')`, [A])
    await salesMembership('SUSPENDED')
    expect((await buyerWrites(token, 'e-7'))?.to_email).toBe('sales@a.test')
    expect((await buyerWrites(token, 'e-7'))?.to_email).toBe('sales@a.test')
  })

  it('a resent reply does not tell the buyer to answer a removed member', async () => {
    await rows('DELETE FROM inquiry_setting WHERE tenant_id = $1', [A])
    await salesMembership('SUSPENDED')
    await answered(A, OWNER)
    const inquiry = uid(n)
    await history(
      'outbound_message',
      `UPDATE outbound_message SET status = 'FAILED', failure_reason = 'provider_rejected:422', reply_to_email = 'sales@a.test' WHERE inquiry_id = $1`,
      [inquiry],
    )
    const [failed] = await rows<{ id: string }>('SELECT id FROM outbound_message WHERE inquiry_id = $1', [inquiry])
    await requeueDelivery(createEntryDb(tdb.appDriver, 'admin'), { tenantId: A, userId: OWNER } as never, inquiry, failed?.id as string, null)
    const [resent] = await rows<{ reply_to_email: string }>('SELECT reply_to_email FROM outbound_message WHERE idempotency_key = $1', [`resend:${failed?.id}`])
    expect(resent?.reply_to_email).toBe('owner@a.test')
  })
})
