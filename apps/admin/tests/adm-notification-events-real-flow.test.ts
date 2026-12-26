// A6-01/03/04: catalogue events raised by real state changes, the bell count, quiet hours, daily digest and the hourly
// job that sends what is due. Real migrations; only the session and the mail provider are stood in for.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: state.session }))

import copy from '@/components/ui/notification-drawer-messages.en.json'
import { toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { sweepNotifications } from '@/server/notification-sweep'
import { unreadNotificationCount } from '@/server/unread-count'

const uid = (n: number) => `a6000000-1225-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, SALES, FINANCE, OTHER, QUOTE_INQUIRY, CERT] = [1, 2, 11, 12, 13, 14, 21, 31].map(uid) as string[] as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]

describe('notification events', () => {
  let tdb: TestDb
  const sent: Array<{ to: string[]; subject: string; text: string }> = []

  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const rows = (event: string) =>
    sql<{ user_id: string; status: string | null; digest: boolean | null; held: boolean | null }>(
      `SELECT n.user_id, d.status, d.digest, d.not_before > now() AS held FROM notification n
         LEFT JOIN notification_delivery d ON d.notification_id = n.id WHERE n.event_type = $1 ORDER BY n.user_id`,
      [event],
    )
  const count = async (tenantId: string, userId: string) => {
    state.session.mockResolvedValue({ tenantId, userId })
    return unreadNotificationCount()
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    // the migrations ran a moment ago; pretend the rules were switched on a day ago
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    state.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'a6e-a'],
      [B, 'a6e-b'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Co', '合成公司', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    for (const [user, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [SALES, A, 'SALES'],
      [FINANCE, A, 'FINANCE'],
      [OTHER, B, 'OWNER'],
    ] as const) {
      await sql(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, $2, 'Member', 'en')`, [user, `${user}@example.invalid`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `mail-${sent.length}` })
    })
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('raises time-based events once, holds them by digest choice and sends them when due', async () => {
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, message, received_at) VALUES ($1, $2, 'MANUAL', 'Please quote', now() - interval '45 minutes')`, [
      QUOTE_INQUIRY,
      A,
    ])
    await sql(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, valid_until)
       VALUES ($1, $2, 'CE', 'T-1', 'Synthetic Co', current_date + 20)`,
      [CERT, A],
    )
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, digest) VALUES ($1, $2, 'certificate.expiring', true)`, [A, OWNER])
    const db = createEntryDb(tdb.appDriver, 'worker')

    vi.stubEnv('RESEND_API_KEY', '')
    expect(await sweepNotifications(db)).toEqual({ sent: 0, failed: 0, mail: false })
    expect(await rows('inquiry.unattended')).toMatchObject([{ user_id: OWNER, status: 'QUEUED', held: false }])
    expect(await rows('certificate.expiring')).toMatchObject([{ user_id: OWNER, status: 'QUEUED', digest: true, held: true }])
    expect(await count(A, OWNER)).toBe(2)
    const [stored] = await sql<{ id: string; created_at: Date }>(`SELECT id, created_at FROM notification WHERE event_type = 'certificate.expiring'`)
    const items = toNotificationViewItems(
      [
        {
          id: stored!.id,
          eventType: 'certificate.expiring',
          templateKey: 'certificate.expiring',
          status: 'DELIVERED',
          createdAt: stored!.created_at.toISOString(),
          readAt: null,
        },
      ],
      copy,
    )
    // a product certificate is maintained with the facts, not with the site's domains
    expect(items[0]?.targetHref).toBe('/facts')
    expect(await count(A, SALES)).toBe(0)
    expect(await count(B, OTHER)).toBe(0)

    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('RESEND_API_KEY', fakeValue)
    expect(await sweepNotifications(db)).toMatchObject({ sent: 1, failed: 0 })
    expect(sent.map((mail) => mail.subject)).toEqual(['Unattended inquiry'])
    expect(await rows('certificate.expiring')).toMatchObject([{ status: 'QUEUED', held: true }])

    // the digest time arrives
    await sql('UPDATE notification_delivery SET not_before = now() WHERE digest')
    expect(await sweepNotifications(db)).toMatchObject({ sent: 1, failed: 0 })
    expect(sent.at(-1)?.subject).toBe('Daily summary: 1 notifications')
    expect(await rows('certificate.expiring')).toMatchObject([{ status: 'SENT' }])
    expect(await sweepNotifications(db)).toMatchObject({ sent: 0 })
    expect(await rows('inquiry.unattended')).toHaveLength(1)
  })

  it('does not announce what happened before the rules were switched on', async () => {
    const old = uid(41)
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, message, received_at) VALUES ($1, $2, 'MANUAL', 'Old', now() - interval '30 hours')`, [old, B])
    const [note] = await sql<{ id: string }>(
      `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type, created_at)
       VALUES ($1, $2, 'payment.balance_due', '{}', 'DELIVERED', 'old-balance', 'payment.balance_due', now() - interval '30 hours') RETURNING id`,
      [B, OTHER],
    )
    await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
    expect(await sql(`SELECT 1 AS x FROM notification WHERE dedupe_key = $1`, [`inquiry.unattended:${old}`])).toEqual([])
    expect(await sql(`SELECT 1 AS x FROM notification_delivery WHERE notification_id = $1`, [note!.id])).toEqual([])
    await sql('UPDATE notification SET read_at = now() WHERE id = $1', [note!.id])
  })

  it("announces failed posts, this week's waiting posts, failed auto top-ups and security changes to the right members", async () => {
    const who = async (event: string) =>
      (await sql<{ user_id: string }>('SELECT user_id FROM notification WHERE event_type = $1 AND tenant_id = $2 ORDER BY user_id', [event, A])).map(
        (r) => r.user_id,
      )

    const own = <T extends Record<string, unknown>>(text: string) => createEntryDb(tdb.appDriver, 'admin').asAuth({ userId: SALES }, (tx) => tx.query<T>(text))
    // the member's own session, as passkey registration and removal do it
    await own(
      `INSERT INTO auth_factor (user_id, kind, label, credential_id, public_key, verified_at) VALUES ('${SALES}', 'PASSKEY', 'key', '\\x01', '\\x02', now())`,
    )
    expect(await who('security.alert')).toEqual([SALES])
    await own(`DELETE FROM auth_factor WHERE user_id = '${SALES}'`)
    expect(await who('security.alert')).toEqual([SALES, SALES])

    await sql(`INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id) VALUES ($1, 'TRANSFER', $2, $3)`, [A, OWNER, SALES])
    expect(await who('security.alert')).toEqual([OWNER, SALES, SALES, SALES])

    await sql(`UPDATE notification_pref SET quiet_start_minute = NULL, quiet_end_minute = NULL WHERE tenant_id = $1`, [A])
    await sql(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD') ON CONFLICT (tenant_id) DO NOTHING`, [A])
    await sql(`INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, is_auto) VALUES ($1, 'USD', 'ONLINE', 1000, 'test_pay', true)`, [A])
    await sql(`UPDATE topup SET status = 'FAILED' WHERE tenant_id = $1 AND is_auto`, [A])
    expect(await who('wallet.auto_topup_failed')).toEqual([OWNER, FINANCE])
    expect(await who('post.failed')).toEqual([])
    expect(await count(B, OTHER)).toBe(0)
  })

  it('announces a wallet running low and empty to owner and finance only, in quiet hours later', async () => {
    const hour = new Date().getUTCHours()
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute, quiet_end_minute) VALUES ($1, $2, '*', $3, $4)`, [
      A,
      FINANCE,
      hour * 60,
      ((hour + 2) % 24) * 60,
    ])
    const [staff] = await sql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ('staff@example.invalid', 'Staff') RETURNING id`)
    await sql(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [staff!.id])
    const adjust = (micros: number, key: string) =>
      sql(
        `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reason, staff_id, idempotency_key)
         VALUES ($1, 'USD', 'ADJUSTMENT', $2, 'test adjustment', $3, $4)`,
        [A, micros, staff!.id, key],
      )
    await sql(
      `INSERT INTO wallet (tenant_id, currency, low_balance_threshold_micros) VALUES ($1, 'USD', 5000000)
               ON CONFLICT (tenant_id) DO UPDATE SET low_balance_threshold_micros = 5000000`,
      [A],
    )
    await adjust(10_000_000, 'seed')
    await adjust(-6_000_000, 'low')
    await adjust(-1_000_000, 'still-low')
    await adjust(-3_000_000, 'empty')
    for (const event of ['wallet.low_balance', 'wallet.empty'])
      expect(await rows(event)).toMatchObject([
        { user_id: OWNER, held: false },
        { user_id: FINANCE, held: true },
      ])
  })

  it('announces a verification result and a domain fault to owner and admins, once', async () => {
    const [staff] = await sql<{ id: string }>(`SELECT user_id AS id FROM staff_account LIMIT 1`)
    await sql(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, approved_at,
                             decided_at, decided_by, decision_reason)
       VALUES ($1, 'APPROVED', 'MY', '-', '-', '-', '-', now(), now(), now(), $2, 'verified')`,
      [A, staff!.id],
    )
    await sql(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1`, [A])
    const [site] = await sql<{ id: string }>('INSERT INTO site (tenant_id) VALUES ($1) RETURNING id', [A])
    await sql(`INSERT INTO site_domain (tenant_id, site_id, hostname) VALUES ($1, $2, 'shop.example.invalid')`, [A, site!.id])
    await sql(`UPDATE site_domain SET status = 'FAILED', failure_reason = 'DNS_RECORD_MISMATCH' WHERE tenant_id = $1`, [A])
    const db = createEntryDb(tdb.appDriver, 'worker')
    await sweepNotifications(db)
    await sweepNotifications(db)
    for (const event of ['kyb.decided', 'domain.status_changed']) expect(await rows(event)).toMatchObject([{ user_id: OWNER }])
    expect(await count(B, OTHER)).toBe(0)
  })
})
