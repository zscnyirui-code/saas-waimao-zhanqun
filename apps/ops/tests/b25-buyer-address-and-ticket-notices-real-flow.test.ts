// The merchant side of platform work: an address without a contact record can still be exported and erased, a data request
// ticket is only finished in /dsar-workflow, every closure of a reopened ticket is announced, and a notice is sent only when
// there is a page to read the answer on. Real migrations and the `ops`, `admin` and `edge` database entries.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { answerBuyerRequest, fileBuyerRequestStep, listBuyerRequests } from '../../../apps/admin/src/server/buyer-privacy.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { mutateOpsDsarInDb, readOpsDsarFromDb } from '../src/server/ops-dsar'
import { mutateOpsTicketInDb } from '../src/server/ops-ticket'

const uid = (n: number) => `c2600000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, OTHER_OWNER, STAFF] = [1, 2, 11, 12, 21].map(uid) as [string, string, string, string, string]
const STAFF_EMAIL = 'staff@platform.example'
const LOOSE = 'loose@buyer.example.invalid'
const LISTED = 'listed@buyer.example.invalid'

describe('buyer addresses without a contact, and ticket notices', () => {
  let tdb: TestDb
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const ops = () => createEntryDb(tdb.appDriver, 'ops')
  const admin = () => createEntryDb(tdb.appDriver, 'admin')
  const session = { tenantId: A, userId: OWNER } as never
  const request = async (type: string, email: string, key: string) => {
    await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: A }, (tx) =>
      tx.query(
        `INSERT INTO public.data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
         VALUES ($1, $2, 'BUYER', $3, $4)`,
        [A, type, email, key],
      ),
    )
    return (await rows<{ id: string }>('SELECT id FROM data_subject_request WHERE idempotency_key = $1', [key]))[0]?.id as string
  }
  const ticketOf = async (requestId: string) =>
    (await rows<{ ticket_id: string }>('SELECT ticket_id FROM data_subject_request WHERE id = $1', [requestId]))[0]?.ticket_id as string
  const dsar = (ticketId: string, body: Record<string, unknown>) =>
    mutateOpsDsarInDb(ops(), { staffId: STAFF, email: STAFF_EMAIL, ticketId, body: { reason: 'buyer asked for it', ...body } })
  const act = (ticketId: string, action: 'resolve' | 'close') => mutateOpsTicketInDb(ops(), { staffId: STAFF, ticketId, action })
  const reply = (ticketId: string, key: string) =>
    mutateOpsTicketInDb(ops(), { staffId: STAFF, ticketId, action: 'reply', body: 'Please see our answer.', idempotencyKey: key })
  const unread = async () =>
    (await rows<{ event_type: string }>(`SELECT event_type FROM notification WHERE user_id = $1 AND read_at IS NULL ORDER BY event_type`, [OWNER])).map(
      (r) => r.event_type,
    )
  const readAll = () => rows('UPDATE notification SET read_at = now() WHERE read_at IS NULL')
  const ticket = async (n: number, category: string, context: Record<string, string> = {}, openedBy: string | null = OWNER) => {
    await rows(`INSERT INTO ticket (id, tenant_id, category, subject, source, opened_by, context) VALUES ($1, $2, $3, 'Help', $6, $4, $5::jsonb)`, [
      uid(n),
      A,
      category,
      openedBy,
      JSON.stringify(context),
      openedBy ? 'ADMIN' : 'STAFF',
    ])
    return uid(n)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const [id, slug] of [
      [A, 'b26-ops-a'],
      [B, 'b26-ops-b'],
    ]) {
      await rows(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, email, tenant] of [
      [OWNER, 'owner-a@t.test', A],
      [OTHER_OWNER, 'owner-b@t.test', B],
      [STAFF, STAFF_EMAIL, null],
    ]) {
      await rows(`INSERT INTO user_account (id, email, display_name, preferred_locale, email_verified_at) VALUES ($1, $2, $2, 'en', now())`, [id, email])
      if (tenant) await rows("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, id])
    }
    await rows(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF])
    for (const tenant of [A, B]) {
      await rows(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, message, idempotency_key)
         VALUES ($1, 'EMAIL', 'Loose', $2, 'keep or erase me', 'loose-inquiry-key-00001')`,
        [tenant, LOOSE],
      )
      await rows(
        `INSERT INTO outreach_declared_contact (tenant_id, buyer_email_norm, buyer_name, buyer_country, declared_source, source_statement)
         VALUES ($1, $2, 'Listed Buyer', 'DE', 'OWN_PAST_CUSTOMERS', 'our past customers')`,
        [tenant, LISTED],
      )
    }
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('erases what is held under an address that has no contact record, in this workspace only', async () => {
    const id = await request('ERASURE', LOOSE, 'b26-loose-erasure-000001')
    expect((await listBuyerRequests(admin(), session)).find((r) => r.id === id)).toMatchObject({ hasRecord: true })
    expect(await answerBuyerRequest(admin(), session, id, 'We hold nothing about you.')).toBe('precondition_failed')
    expect(await fileBuyerRequestStep(admin(), session, id)).toBe('ok')
    const tid = await ticketOf(id)
    await dsar(tid, { action: 'take' })
    await dsar(tid, { action: 'verify' })
    await dsar(tid, { action: 'erase', reply: 'Your data has been erased.' })
    expect(await rows('SELECT tenant_id FROM inquiry WHERE buyer_email = $1', [LOOSE])).toEqual([{ tenant_id: B }])
    expect((await listBuyerRequests(admin(), session)).find((r) => r.id === id)).toMatchObject({ status: 'COMPLETED', hasRecord: false })
  })

  it('counts and erases a mail the buyer sent from another address', async () => {
    const work = 'work-address@buyer.example.invalid'
    for (const tenant of [A, B]) {
      await rows(
        `WITH i AS (INSERT INTO inquiry (tenant_id, channel, buyer_email, message, idempotency_key)
                    VALUES ($1, 'EMAIL', 'home-address@buyer.example.invalid', 'first message', 'work-mail-key-000001') RETURNING id)
         INSERT INTO inbound_message (tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text)
         SELECT $1, i.id, 'mail-' || $1::text, $2, 'Re: quote', 'call me at work' FROM i`,
        [tenant, work],
      )
    }
    const id = await request('ERASURE', work, 'b26-work-erasure-000001')
    expect((await listBuyerRequests(admin(), session)).find((r) => r.id === id)).toMatchObject({ hasRecord: true })
    expect(await answerBuyerRequest(admin(), session, id, 'We hold nothing about you.')).toBe('precondition_failed')
    expect(await fileBuyerRequestStep(admin(), session, id)).toBe('ok')
    const tid = await ticketOf(id)
    await dsar(tid, { action: 'take' })
    await dsar(tid, { action: 'verify' })
    await dsar(tid, { action: 'erase', reply: 'Your data has been erased.' })
    expect(await rows('SELECT tenant_id FROM inbound_message WHERE from_email = $1', [work])).toEqual([{ tenant_id: B }])
  })

  it('exports what is held under such an address', async () => {
    const id = await request('ACCESS', LISTED, 'b26-listed-access-000001')
    expect(await fileBuyerRequestStep(admin(), session, id)).toBe('ok')
    const tid = await ticketOf(id)
    const view = (await readOpsDsarFromDb(ops(), { staffId: STAFF, email: STAFF_EMAIL })).view.cases.find(
      (c) => c.source === 'BUYER_FILED' && c.buyer === LISTED,
    )
    expect(view).toBeDefined()
    await dsar(tid, { action: 'take' })
    await dsar(tid, { action: 'verify' })
    await dsar(tid, { action: 'close', outcome: 'COMPLETED', reply: 'Your file is ready.' })
    const file = (await rows<{ content: string }>('SELECT content FROM dsar_export_file WHERE ticket_id = $1', [tid]))[0]?.content ?? ''
    expect(JSON.parse(file).data.outreachList).toHaveLength(1)
    const nothing = await request('ERASURE', 'nobody@buyer.example.invalid', 'b26-nobody-erasure-000001')
    expect(await answerBuyerRequest(admin(), session, nothing, 'We hold nothing about you.')).toBe('ok')
  })

  it('refuses Resolve and Close on the ordinary ticket page for a data request, leaving it open for /dsar-workflow', async () => {
    const id = await request('ERASURE', LISTED, 'b26-listed-erasure-000001')
    expect(await fileBuyerRequestStep(admin(), session, id)).toBe('ok')
    const tid = await ticketOf(id)
    await expect(act(tid, 'resolve')).rejects.toMatchObject({ code: 'precondition_failed' })
    await expect(act(tid, 'close')).rejects.toMatchObject({ code: 'precondition_failed' })
    expect(await rows('SELECT status FROM ticket WHERE id = $1', [tid])).toEqual([{ status: 'OPEN' }])
    await dsar(tid, { action: 'take' })
    await dsar(tid, { action: 'verify' })
    await dsar(tid, { action: 'erase', reply: 'Your data has been erased.' })
    expect(await rows('SELECT status FROM data_subject_request WHERE id = $1', [id])).toEqual([{ status: 'COMPLETED' }])
  })

  it('announces the closure of a reopened ticket again, and resolve followed by close once', async () => {
    await readAll()
    const tid = await ticket(41, 'GENERAL')
    await act(tid, 'resolve')
    await act(tid, 'resolve')
    await act(tid, 'close')
    expect(await unread()).toEqual(['ticket.closed'])
    await readAll()
    await rows(`UPDATE ticket SET status = 'OPEN' WHERE id = $1`, [tid])
    await act(tid, 'resolve')
    expect(await unread()).toEqual(['ticket.closed'])
  })

  it('announces an answer only where there is a page to read it on', async () => {
    await readAll()
    await reply(await ticket(42, 'KYB'), 'b26-reply-kyb-000001')
    await reply(await ticket(43, 'ACCOUNT_RECOVERY'), 'b26-reply-account-000001')
    await reply(await ticket(44, 'GENERAL', {}, null), 'b26-reply-nobody-000001')
    await reply(await ticket(45, 'BILLING_DISPUTE'), 'b26-reply-dispute-000001')
    expect(await unread()).toEqual([])
    await reply(await ticket(46, 'BILLING_DISPUTE', { usageChargeId: uid(99) }), 'b26-reply-dispute-000002')
    await reply(await ticket(47, 'DATA_SUBJECT_REQUEST', { privacyContactId: uid(98), action: 'export' }), 'b26-reply-contact-000001')
    await reply(await ticket(48, 'DATA_SUBJECT_REQUEST', { kind: 'lookup' }), 'b26-reply-member-000001')
    expect(await unread()).toEqual(['contact.privacy_answered', 'privacy.request_answered', 'wallet.dispute_answered'])
  })
})
