// A6-04 / A6-06: an alert e-mail that quiet hours hold back is handed to the mail provider at once with a later send time.
// The merchant's delivery list must say "queued" while it is held and "sent" once that time has passed, never "failed", and
// pressing resend must not mail the member a second time. Real public intake, migrations and route handlers; only the
// session and the provider's HTTP endpoint are stood in for.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { sendInquiryReceipt } from '../../storefront-worker/src/inquiry-receipt.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as RESEND } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend/route'
import { GET } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'

const ORIGIN = 'https://admin.neutral-host.test'
const KEY = 'a6-held-mail-000001'
const uid = (n: number) => `a6000000-1248-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, COLLEAGUE, OTHER] = [1, 2, 11, 12, 13].map(uid) as [string, string, string, string, string]

type Item = { id: string; source: string; status: string; sentAtIso: string | null; failedAtIso: string | null }
type View = { items: Item[]; deliveries: { id: string; status: string }[]; notificationDeliveries: { id: string; status: string }[] }

describe('alert e-mail held for quiet hours', () => {
  let tdb: TestDb
  let inquiryId = ''
  let heldId = ''
  const mailed: { to: string[]; scheduled_at?: string }[] = []

  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  /** Moves the stored row back in time, as the clock would. */
  const age = (id: string, set: string) =>
    tdb.execWithNotices(`BEGIN; ALTER TABLE notification_delivery DISABLE TRIGGER USER; SET LOCAL ROLE app_platform;
      UPDATE notification_delivery SET created_at = now() - interval '3 hours', updated_at = now() - interval '3 hours', ${set} WHERE id = '${id}';
      RESET ROLE; ALTER TABLE notification_delivery ENABLE TRIGGER USER; COMMIT`)
  const list = async (tenantId: string, userId: string) => {
    ctx.session = { tenantId, userId }
    return GET(new Request(`${ORIGIN}/api/x`), { params: Promise.resolve({ inquiryId }) })
  }
  const seen = async (id: string, userId = OWNER) => {
    const res = await list(A, userId)
    expect(res.status).toBe(200)
    const view = (await res.json()) as View
    return {
      item: view.items.find((d) => d.id === id),
      studio: view.deliveries.find((d) => d.id === id)?.status,
      own: view.notificationDeliveries.find((d) => d.id === id)?.status,
    }
  }
  const press = async (deliveryId: string) => {
    ctx.session = { tenantId: A, userId: OWNER }
    const res = await RESEND(
      new Request(`${ORIGIN}/api/x`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'original' }),
      }),
      { params: Promise.resolve({ inquiryId, deliveryId }) },
    )
    return { status: res.status, body: await res.json() }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    vi.stubEnv('RESEND_FROM_EMAIL', 'alerts@mail.platform.example')
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      mailed.push(JSON.parse(init.body))
      return Response.json({ id: `mail-${mailed.length}` })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'held-a'],
      [B, 'held-b'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    for (const [user, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [COLLEAGUE, A, 'ADMIN'],
      [OTHER, B, 'OWNER'],
    ] as const) {
      await sql(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, 'Member', 'en')`, [user, `${user}@example.invalid`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }
    // the owner is in quiet hours now; no time zone is stored, so the window is read in UTC
    const hour = new Date().getUTCHours()
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute, quiet_end_minute) VALUES ($1, $2, '*', $3, $4)`, [
      A,
      OWNER,
      hour * 60,
      ((hour + 3) % 24) * 60,
    ])

    const edge = createEntryDb(tdb.appDriver, 'edge')
    await acceptPublicInquiryInDb(
      edge,
      { tenantId: A },
      {
        idempotencyKey: KEY,
        message: 'Please quote.',
        consent: { explicit: true },
        buyerEmail: 'buyer@example.invalid',
        buyerCountry: 'DE',
        intakeSignals: { entryKind: 'CONTACT_FORM' },
      },
    )
    await sendInquiryReceipt(edge, A, KEY, '/en/contact', 'en')
    const held = () =>
      sql<{ id: string; inquiry_id: string; provider_message_id: string | null }>(
        `SELECT d.id, i.id AS inquiry_id, d.provider_message_id
           FROM notification_delivery d JOIN notification n ON n.id = d.notification_id JOIN inquiry i ON n.dedupe_key = 'inquiry.received:' || i.id
          WHERE n.user_id = $1 AND d.channel = 'EMAIL'`,
        [OWNER],
      )
    await vi.waitFor(async () => expect((await held())[0]?.provider_message_id).toBeTruthy(), { timeout: 10_000 })
    const [row] = await held()
    heldId = row!.id
    inquiryId = row!.inquiry_id
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('was handed to the provider once with a later send time', () => {
    const toOwner = mailed.filter((mail) => mail.to[0] === `${OWNER}@example.invalid`)
    expect(toOwner).toHaveLength(1)
    expect(new Date(toOwner[0]!.scheduled_at!).getTime()).toBeGreaterThan(Date.now())
  })

  it('is listed as queued while the quiet hours last, not as failed, and resend sends nothing', async () => {
    await age(heldId, `not_before = now() + interval '2 hours'`)
    const { item, studio, own } = await seen(heldId)
    expect(item).toMatchObject({ source: 'MEMBER_NOTIFICATION', status: 'QUEUED', sentAtIso: null, failedAtIso: null })
    expect([studio, own]).toEqual(['queued', 'QUEUED'])

    const before = mailed.length
    expect(await press(heldId)).toMatchObject({ status: 409, body: { reason: 'not_failed' } })
    expect(mailed).toHaveLength(before)
  })

  it('is listed as sent at the end of the quiet hours', async () => {
    await age(heldId, `not_before = now() - interval '1 hour'`)
    const { item, studio, own } = await seen(heldId)
    expect(item).toMatchObject({ status: 'SENT', failedAtIso: null })
    expect([studio, own]).toEqual(['sent', 'SENT'])
    // the time shown is when it went out, not when it was handed over
    const sentAt = Date.now() - new Date(item!.sentAtIso ?? 0).getTime()
    expect(sentAt).toBeGreaterThan(55 * 60_000)
    expect(sentAt).toBeLessThan(65 * 60_000)
  })

  it('does not mail the member again after it was sent, however often resend is pressed', async () => {
    await age(heldId, `not_before = now() - interval '1 hour'`)
    const before = mailed.length
    for (const reply of [await press(heldId), await press(heldId)]) expect(reply).toMatchObject({ status: 409, body: { reason: 'not_failed' } })
    expect(mailed).toHaveLength(before)
    expect(await sql('SELECT 1 FROM notification_delivery WHERE fallback_of_id = $1', [heldId])).toHaveLength(0)
  })

  it('stays private to its recipient and its tenant', async () => {
    expect((await seen(heldId, COLLEAGUE)).item).toBeUndefined()
    const foreign = await list(B, OTHER)
    expect(foreign.status).toBe(404)
    expect((await foreign.json()).code).toBe('not_found')
  })

  it('still lists an e-mail the provider never confirmed as failed, and resend sends it once', async () => {
    // claimed, but no message id was ever stored: nobody knows that it went out
    const [note] = await sql<{ id: string }>(
      `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
       VALUES ($1, $2, 'inquiry.received', jsonb_build_object('inquiryId', $3::text), 'DELIVERED', 'held-lost', 'inquiry.received') RETURNING id`,
      [A, OWNER, inquiryId],
    )
    const [lost] = await sql<{ id: string }>(
      `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, provider, attempts)
       VALUES ($1, $2, 'EMAIL', 'held-lost', 'resend', 1) RETURNING id`,
      [A, note!.id],
    )
    await age(lost!.id, `not_before = now() - interval '1 hour'`)
    expect((await seen(lost!.id)).item).toMatchObject({ status: 'FAILED' })

    const before = mailed.length
    expect(await press(lost!.id)).toMatchObject({ status: 200, body: { delivery: { status: 'sent' } } })
    await press(lost!.id)
    expect(mailed).toHaveLength(before + 1)
  })
})
