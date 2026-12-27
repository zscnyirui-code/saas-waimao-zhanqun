// The merchant side of what platform staff do: a withdrawn notice leaves the bell, a support reply or closure is announced
// once, and a buyer's public data request is handled with the existing steps and shows its real state.
// Real migrations and the `ops`, `admin` and `edge` database entries.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { answerBuyerRequest, fileBuyerRequestStep } from '../../../apps/admin/src/server/buyer-privacy.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { mutateOpsDsarInDb, readOpsDsarFromDb } from '../src/server/ops-dsar'
import { mutateOpsAnnouncementInDb, publishOpsAnnouncement, readOpsAnnouncements } from '../src/server/ops-notices'
import { mutateOpsTicketInDb } from '../src/server/ops-ticket'

const uid = (n: number) => `c2500000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, OTHER_OWNER, STAFF, TICKET] = [1, 2, 11, 12, 21, 31].map(uid) as [string, string, string, string, string, string]
const STAFF_EMAIL = 'staff@platform.example'
const BUYER = 'hannah@buyer.example.invalid'

describe('what staff do, as the merchant sees it', () => {
  let tdb: TestDb
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const ops = () => createEntryDb(tdb.appDriver, 'ops')
  const bell = async (tenantId: string, userId: string) =>
    (
      await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query<{ event_type: string }>(`SELECT event_type FROM notification WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL ORDER BY event_type`, [
          tenantId,
          userId,
        ]),
      )
    ).rows.map((r) => r.event_type)
  const mailsQueued = async (event: string) =>
    (
      await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM notification_delivery d JOIN notification x ON x.id = d.notification_id
          WHERE d.channel = 'EMAIL' AND x.event_type = $1`,
        [event],
      )
    )[0]?.n

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const [id, slug] of [
      [A, 'b25-ops-a'],
      [B, 'b25-ops-b'],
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
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('takes a withdrawn notice out of every bell and unread count, and leaves the other notice', async () => {
    const publish = (title: string, key: string, tenantId?: string) =>
      publishOpsAnnouncement(ops(), STAFF, {
        titleEn: title,
        bodyEn: `${title} body`,
        ...(tenantId ? { tenantId } : {}),
        reason: 'planned notice',
        idempotencyKey: key,
      })
    await publish('Outage', 'b25-notice-all-0001')
    await publish('Only for B', 'b25-notice-b-000002', B)
    const listed = await readOpsAnnouncements(ops(), { staffId: STAFF, email: STAFF_EMAIL })
    const outage = listed.items.find((i) => i.title.en === 'Outage')
    expect(await bell(A, OWNER)).toEqual(['announcement.published'])
    await mutateOpsAnnouncementInDb(ops(), {
      staff: { staffId: STAFF, displayName: 'Staff', staffRole: 'PLATFORM_ADMIN' },
      body: { operation: 'withdraw', announcementRef: outage?.announcementRef, reason: 'sent by mistake', idempotencyKey: 'b25-notice-withdraw-1' },
    } as never)
    expect(await bell(A, OWNER)).toEqual([])
    expect(await bell(B, OTHER_OWNER)).toEqual(['announcement.published'])
  })

  it('tells the member who opened a ticket about each reply once, and about its closure once', async () => {
    await rows(`INSERT INTO ticket (id, tenant_id, category, subject, source, opened_by) VALUES ($1, $2, 'GENERAL', 'Help', 'ADMIN', $3)`, [TICKET, A, OWNER])
    const act = (command: { action: 'reply'; body: string; idempotencyKey: string } | { action: 'resolve' | 'close' }) =>
      mutateOpsTicketInDb(ops(), { staffId: STAFF, ticketId: TICKET, ...command })
    const reply = { action: 'reply' as const, body: 'We fixed it', idempotencyKey: 'b25-reply-000000001' }
    await act(reply)
    await act(reply)
    expect((await bell(A, OWNER)).filter((e) => e === 'ticket.replied')).toHaveLength(1)
    await act({ action: 'resolve' })
    await act({ action: 'close' })
    await act({ action: 'close' })
    expect((await bell(A, OWNER)).filter((e) => e === 'ticket.closed')).toHaveLength(1)
    expect(await mailsQueued('ticket.replied')).toBe(1)
    expect(await mailsQueued('ticket.closed')).toBe(1)
    expect((await bell(B, OTHER_OWNER)).filter((e) => e.startsWith('ticket.'))).toEqual([])
  })

  it('shows staff a buyer request as delivered, and runs it through the existing erasure to a recorded end', async () => {
    const [contact] = await rows<{ id: string }>('INSERT INTO contact (tenant_id, name, email) VALUES ($1, $2, $3) RETURNING id', [A, 'Hannah', BUYER])
    await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: A }, (tx) =>
      tx.query(
        `INSERT INTO public.data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
         VALUES ($1, 'ERASURE', 'BUYER', $2, 'b25-ops-buyer-0000001')`,
        [A, BUYER],
      ),
    )
    const view = async () => (await readOpsDsarFromDb(ops(), { staffId: STAFF, email: STAFF_EMAIL })).view.cases
    const [before] = await view()
    expect(before).toMatchObject({ source: 'BUYER_SITE', status: 'RECEIVED' })
    expect(before?.merchantNotifiedAt).not.toBeNull()

    const db = createEntryDb(tdb.appDriver, 'admin')
    const session = { tenantId: A, userId: OWNER }
    const [request] = await rows<{ id: string }>('SELECT id FROM data_subject_request WHERE tenant_id = $1', [A])
    expect(await fileBuyerRequestStep(db, { tenantId: B, userId: OTHER_OWNER } as never, request?.id as string)).toBe('not_found')
    expect(await fileBuyerRequestStep(db, session as never, request?.id as string)).toBe('ok')
    const linked = await view()
    expect(linked).toHaveLength(1)
    expect(linked[0]).toMatchObject({ source: 'BUYER_FILED', kind: 'ERASURE', status: 'NEW', dueAt: before?.dueAt })

    const step = (action: string, extra: object = {}) =>
      mutateOpsDsarInDb(ops(), {
        staffId: STAFF,
        email: STAFF_EMAIL,
        ticketId: linked[0]?.id as string,
        body: { action, reason: 'checked with merchant', ...extra },
      })
    await step('take')
    await step('verify')
    await step('erase', { reply: 'The buyer data is erased.' })
    expect((await view())[0]).toMatchObject({ status: 'COMPLETED' })
    expect(await rows('SELECT status FROM data_subject_request WHERE tenant_id = $1', [A])).toEqual([{ status: 'COMPLETED' }])
    expect((await rows<{ email: string | null }>('SELECT email FROM contact WHERE id = $1', [contact?.id]))[0]?.email).toBeNull()
    expect(await bell(A, OWNER)).toContain('privacy.request_answered')
    expect(await bell(B, OTHER_OWNER)).not.toContain('privacy.request_answered')
  })

  it('shows staff what the merchant recorded, and tells the merchant once when staff close a buyer request', async () => {
    const file = async (n: number) => {
      await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: B }, (tx) =>
        tx.query(
          `INSERT INTO public.data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
           VALUES ($1, 'RECTIFICATION', 'BUYER', $2, $3)`,
          [B, BUYER, `b25-ops-close-000000${n}`],
        ),
      )
      return (await rows<{ id: string }>('SELECT id FROM data_subject_request WHERE idempotency_key = $1', [`b25-ops-close-000000${n}`]))[0]?.id as string
    }
    const db = createEntryDb(tdb.appDriver, 'admin')
    const answered = await file(1)
    expect(await answerBuyerRequest(db, { tenantId: B, userId: OTHER_OWNER } as never, answered, 'Fixed and replied.')).toBe('ok')
    const closed = await file(2)
    const answeredBefore = (await bell(B, OTHER_OWNER)).filter((e) => e === 'privacy.request_answered').length
    const step = (action: string, extra: object = {}) =>
      mutateOpsDsarInDb(ops(), { staffId: STAFF, email: STAFF_EMAIL, ticketId: closed, body: { action, reason: 'checked with merchant', ...extra } })
    await step('forward')
    await step('close', { outcome: 'REJECTED', reply: 'No action was taken on this request.' })
    await expect(step('close', { outcome: 'REJECTED', reply: 'No action was taken on this request.' })).rejects.toThrow()
    expect((await bell(B, OTHER_OWNER)).filter((e) => e === 'privacy.request_answered')).toHaveLength(answeredBefore + 1)
    expect(await mailsQueued('privacy.request_answered')).toBeGreaterThan(0)
    const view = (await readOpsDsarFromDb(ops(), { staffId: STAFF, email: STAFF_EMAIL })).view.cases
    expect(
      view
        .filter((c) => c.source === 'BUYER_SITE')
        .map((c) => [c.status, c.outcomeNote])
        .sort(),
    ).toEqual([
      ['COMPLETED', 'Fixed and replied.'],
      ['REJECTED', 'No action was taken on this request.'],
    ])
  })
})
