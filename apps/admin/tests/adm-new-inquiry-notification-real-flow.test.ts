// A6-03/04/06/07, event "new inquiry": a website inquiry stored through the public entry notifies the members who handle
// inquiries; real migrations and the real inbox route, only the session and the mail provider are stood in for.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, type PublicInquirySubmission } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { sendInquiryReceipt } from '../../storefront-worker/src/inquiry-receipt.ts'

const state = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: state.session }))

import { GET as inbox } from '@/app/api/notifications/route'
import messages from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'

const uid = (n: number) => `a6000000-1212-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, SALES, EDITOR, OTHER, PRODUCT] = [1, 2, 11, 12, 13, 14, 21].map(uid) as [string, string, string, string, string, string, string]

describe('new-inquiry notification', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>

  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const submit = async (key: string, extra: Partial<PublicInquirySubmission> = {}) =>
    acceptPublicInquiryInDb(
      edge,
      { tenantId: A },
      {
        idempotencyKey: `a6-notify-${key}`.padEnd(16, '0'),
        message: 'Please quote.',
        consent: { explicit: true },
        buyerEmail: 'buyer@example.invalid',
        buyerCountry: 'DE',
        viewedProductIds: [PRODUCT],
        intakeSignals: { entryKind: 'CONTACT_FORM', requestedQuantity: 500 },
        ...extra,
      },
    )
  const seenBy = async (tenantId: string, userId: string) => {
    state.session.mockResolvedValue({ tenantId, userId })
    const res = await inbox()
    expect(res.status).toBe(200)
    return parseNotificationsPayload(await res.json())!.items
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    edge = createEntryDb(tdb.appDriver, 'edge')
    state.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'a6-a'],
      [B, 'a6-b'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    for (const [user, tenant, role, locale] of [
      [OWNER, A, 'OWNER', 'en'],
      [SALES, A, 'SALES', 'zh-CN'],
      [EDITOR, A, 'EDITOR', 'en'],
      [OTHER, B, 'OWNER', 'en'],
    ] as const) {
      await sql(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, 'Member', $3)`, [user, `${user}@example.invalid`, locale])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }
    await sql(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, 'LED 面板灯', 'led-panel')`, [PRODUCT, A])
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('notifies each inquiry handler once, only in its own tenant, and words the title', async () => {
    await submit('first')
    await submit('first')

    const items = await seenBy(A, OWNER)
    expect(items).toHaveLength(1)
    expect(await seenBy(A, SALES)).toHaveLength(1)
    expect(await seenBy(A, EDITOR)).toHaveLength(0)
    expect(await seenBy(B, OTHER)).toHaveLength(0)
    const [inquiry] = await sql<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = $1', [A])
    expect(toNotificationViewItems(items, messages, 'en')[0]).toMatchObject({
      title: 'New inquiry: Germany, LED 面板灯, 500 pcs',
      targetHref: `/inquiries/${inquiry!.id}`,
    })
    expect(toNotificationViewItems(items, messages, 'zh-CN')[0]?.title).toBe('新询盘：德国，LED 面板灯 500 件')
  })

  it('sends nothing for spam, blocked senders, test inquiries or newsletter subscriptions', async () => {
    await sql(`INSERT INTO inquiry_sender_block (tenant_id, kind, value, created_by) VALUES ($1, 'EMAIL', 'junk@example.invalid', $2)`, [A, OWNER])
    await submit('blocked', { buyerEmail: 'junk@example.invalid' })
    await submit('test', { isTest: true })
    await submit('subscribe', { intakeSignals: { entryKind: 'SUBSCRIBE' } })
    expect(await seenBy(A, OWNER)).toHaveLength(1)
  })

  it('records the e-mail per channel: not sent without a key, held in quiet hours, off when turned off', async () => {
    const emails = () =>
      sql<{ user_id: string; status: string; provider_message_id: string | null; held: boolean }>(
        `SELECT n.user_id, d.status, d.provider_message_id, d.not_before > now() AS held
           FROM notification_delivery d JOIN notification n ON n.id = d.notification_id
          WHERE n.dedupe_key = 'inquiry.received:' || (SELECT id FROM inquiry WHERE idempotency_key = $1) ORDER BY n.user_id`,
        [`a6-notify-${key}`.padEnd(16, '0')],
      )
    const sent: Array<{ to: string[]; subject: string }> = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `mail-${sent.length}` })
    })
    const deliver = async () => {
      await sendInquiryReceipt(edge, A, `a6-notify-${key}`.padEnd(16, '0'), '/en/contact', 'en')
      await vi.waitFor(async () => expect((await emails()).every((row) => row.provider_message_id)).toBe(true))
    }

    let key = 'nokey'
    vi.stubEnv('RESEND_API_KEY', '')
    await submit(key)
    await sendInquiryReceipt(edge, A, `a6-notify-${key}`.padEnd(16, '0'), '/en/contact', 'en')
    expect(await emails()).toMatchObject([{ status: 'QUEUED' }, { status: 'QUEUED' }])
    expect(sent).toHaveLength(0)

    // the owner is in quiet hours now, the sales member turned the e-mail off for this event
    const hour = new Date().getUTCHours()
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute, quiet_end_minute) VALUES ($1, $2, '*', $3, $4)`, [
      A,
      OWNER,
      hour * 60,
      ((hour + 2) % 24) * 60,
    ])
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, 'inquiry.received', '{}')`, [A, SALES])
    key = 'quiet'
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    await submit(key)
    await sendInquiryReceipt(edge, A, `a6-notify-${key}`.padEnd(16, '0'), '/en/contact', 'en')
    await vi.waitFor(() => expect(sent.some((mail) => mail.to[0] === 'buyer@example.invalid')).toBe(true))
    // held: the storefront leaves it for the hourly job, which sends it once the quiet hours are over
    expect(await emails()).toMatchObject([{ user_id: OWNER, status: 'QUEUED', held: true, provider_message_id: null }])
    expect(sent.some((mail) => mail.to[0] === `${OWNER}@example.invalid`)).toBe(false)
    expect(await seenBy(A, SALES)).toHaveLength(3)
    await sql('UPDATE notification_delivery SET not_before = now() WHERE tenant_id = $1 AND status = $2 AND not_before > now()', [A, 'QUEUED'])
    await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
    expect(await emails()).toMatchObject([{ user_id: OWNER, status: 'SENT' }])
    const alert = sent.find((mail) => mail.to[0] === `${OWNER}@example.invalid`)!
    expect(alert.subject).toBe('New inquiry: Germany, LED 面板灯, 500 pcs')

    await sql('DELETE FROM notification_pref WHERE tenant_id = $1', [A])
    key = 'awake'
    await submit(key)
    await deliver()
    expect(await emails()).toMatchObject([{ status: 'SENT' }, { status: 'SENT' }])
  })

  it('still stores the inquiry when the notification cannot be written', async () => {
    await tdb.admin.transaction((tx) => tx.query('ALTER TABLE notification ADD CONSTRAINT a6_test_break CHECK (false) NOT VALID'))
    await expect(submit('broken')).resolves.toEqual({ accepted: true })
    expect(await sql('SELECT 1 FROM inquiry WHERE idempotency_key = $1', ['a6-notify-broken'.padEnd(16, '0')])).toHaveLength(1)
  })
})
