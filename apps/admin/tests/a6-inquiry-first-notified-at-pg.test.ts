// A6-INQUIRY-FIRST-NOTIFIED-AT-PG: verify inquiry.first_notified_at is maintained when
// inquiry notification_delivery reaches SENT/DELIVERED and historical SENT/DELIVERED rows are backfilled.
import { randomUUID } from 'node:crypto'
import { acceptPublicInquiryInDb, claimInquiryAlertMailsInDb, recordInquiryAlertMailInDb } from '@platform/db-repositories/public-inquiry-intake'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requeueDelivery } from '@/server/inquiry-actions'
import { dispatchQueuedAlert } from '@/server/reply-dispatch'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations, migrateUp } from '../../../packages/db/src/migrations.ts'
import { createEmptyPglite, createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const id = (n: number) => `a6135200-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = id(1)
const TENANT_B = id(2)
const OWNER_A = id(11)
const ADMIN_A = id(12)
const OWNER_B = id(21)

function makeSession(tenantId: string, userId: string): AdminSession {
  return { tenantId, userId }
}

describe('A6: inquiry.first_notified_at maintenance and historical backfill', () => {
  let tdb: TestDb
  let providerStatus = 200
  let msgSeq = 0

  beforeAll(async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'alerts@mail.platform.example')
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('https://api.resend.com/emails')
      msgSeq += 1
      return providerStatus === 200
        ? Response.json({ id: `provider_msg_${msgSeq}` })
        : Response.json({ message: 'upstream rejected' }, { status: providerStatus })
    })

    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'a6-first-notified-a', 'Tenant A Ltd', '租户甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'a6-first-notified-b', 'Tenant B Ltd', '租户乙', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, time_zone)
         VALUES
           ($1::uuid, 'owner-a@merchant.example', 'Owner A', 'UTC'),
           ($2::uuid, 'admin-a@merchant.example', 'Admin A', 'UTC'),
           ($3::uuid, 'owner-b@merchant.example', 'Owner B', 'UTC')`,
        [OWNER_A, ADMIN_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($1::uuid, $4::uuid, 'ADMIN', 'ACTIVE'),
           ($2::uuid, $5::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, ADMIN_A, OWNER_B],
      )
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  async function platformQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<T>(sql, params)
      return res.rows
    })
  }

  it('sets inquiry.first_notified_at when web inquiry alert reaches SENT via a6_record_inquiry_mail and keeps earliest sent_at across multiple recipients', async () => {
    const edgeDb = createEntryDb(tdb.appDriver, 'edge')
    const idempotencyKey = `web-inq-alert-${randomUUID()}`

    await acceptPublicInquiryInDb(
      edgeDb,
      { tenantId: TENANT_A },
      {
        idempotencyKey,
        buyerName: 'Clara Hoffmann',
        buyerEmail: 'clara@hoffmann-lighting.example',
        buyerCountry: 'DE',
        language: 'en',
        message: 'Please send quotation for 500 waterproof linear LED fixtures.',
        consent: { version: 'v1', acceptedAt: '2026-12-25T10:00:00Z' },
      },
    )

    const [createdInq] = await platformQuery<{ id: string; first_notified_at: string | null }>(
      `SELECT id, first_notified_at::text AS first_notified_at
         FROM inquiry
        WHERE tenant_id = $1::uuid AND idempotency_key = $2`,
      [TENANT_A, idempotencyKey],
    )
    expect(createdInq).toBeDefined()
    expect(createdInq?.first_notified_at).toBeNull()

    const claimed = await claimInquiryAlertMailsInDb(edgeDb, TENANT_A, idempotencyKey, 'resend')
    expect(claimed).toHaveLength(2)

    const [firstMail, secondMail] = claimed
    if (!createdInq || !firstMail || !secondMail) throw new Error('expected created inquiry and two claimed alert mails')
    await recordInquiryAlertMailInDb(edgeDb, TENANT_A, firstMail.delivery_id, { messageId: 'resend_web_01' })

    const [firstDelivery] = await platformQuery<{ status: string; sent_at: string | null }>(
      `SELECT status, sent_at::text AS sent_at FROM notification_delivery WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, firstMail.delivery_id],
    )
    expect(firstDelivery?.status).toBe('SENT')
    expect(firstDelivery?.sent_at).not.toBeNull()

    const [afterFirst] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, createdInq.id],
    )
    expect(afterFirst?.first_notified_at).not.toBeNull()
    expect(afterFirst?.first_notified_at).toBe(firstDelivery?.sent_at)

    // Ensure a small clock advance before second recipient delivery completes so we prove first_notified_at is not overwritten.
    await platformQuery(`SELECT pg_sleep(0.02)`)
    await recordInquiryAlertMailInDb(edgeDb, TENANT_A, secondMail.delivery_id, { messageId: 'resend_web_02' })

    const [secondDelivery] = await platformQuery<{ status: string; sent_at: string | null }>(
      `SELECT status, sent_at::text AS sent_at FROM notification_delivery WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, secondMail.delivery_id],
    )
    expect(secondDelivery?.status).toBe('SENT')
    expect(secondDelivery?.sent_at).not.toBe(firstDelivery?.sent_at)

    const [afterSecond] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, createdInq.id],
    )
    expect(afterSecond?.first_notified_at).toBe(firstDelivery?.sent_at)
  })

  it('keeps first_notified_at NULL on FAILED dispatch, sets it on fallback/retry SENT via dispatchQueuedAlert, and does not overwrite on later SENT/DELIVERED', async () => {
    const adminDb = createEntryDb(tdb.appDriver, 'admin')
    const ownerSession = makeSession(TENANT_A, OWNER_A)
    const adminSession = makeSession(TENANT_A, ADMIN_A)
    const inqId = randomUUID()
    const peerTenantInqId = randomUUID()
    const ownerNotifId = randomUUID()
    const adminNotifId = randomUUID()
    const ownerDeliveryId = randomUUID()
    const adminDeliveryId = randomUUID()

    await platformQuery(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message, status)
       VALUES
         ($1::uuid, $2::uuid, 'MANUAL', 'buyer-retry@example.com', 'Retry alert flow inquiry', 'NEW'),
         ($3::uuid, $4::uuid, 'MANUAL', 'peer@example.com', 'Other tenant inquiry', 'NEW')`,
      [inqId, TENANT_A, peerTenantInqId, TENANT_B],
    )
    await platformQuery(
      `INSERT INTO notification (id, tenant_id, user_id, template_key, event_type, payload, dedupe_key)
       VALUES
         ($1::uuid, $3::uuid, $4::uuid, 'inquiry.received', 'inquiry.received', jsonb_build_object('inquiry_id', $6::text), $7),
         ($2::uuid, $3::uuid, $5::uuid, 'inquiry.unattended', 'inquiry.unattended', jsonb_build_object('inquiryId', $6::text, 'minutes', 5), $8)`,
      [ownerNotifId, adminNotifId, TENANT_A, OWNER_A, ADMIN_A, inqId, `inq-rec:${inqId}:owner`, `inquiry.unattended:${inqId}:admin`],
    )
    await platformQuery(
      `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key)
       VALUES
         ($1::uuid, $3::uuid, $4::uuid, 'EMAIL', $6),
         ($2::uuid, $3::uuid, $5::uuid, 'EMAIL', $7)`,
      [ownerDeliveryId, adminDeliveryId, TENANT_A, ownerNotifId, adminNotifId, `${ownerNotifId}:EMAIL`, `${adminNotifId}:EMAIL`],
    )

    // 1. First attempt fails -> status = FAILED -> inquiry.first_notified_at stays NULL
    providerStatus = 502
    const failedDispatch = await dispatchQueuedAlert(adminDb, ownerSession, ownerDeliveryId)
    expect(failedDispatch.status).toBe('FAILED')

    const [afterFail] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, inqId],
    )
    expect(afterFail?.first_notified_at).toBeNull()

    // 2. Retry / fallback succeeds -> fallback notification_delivery transitions to SENT -> inquiry.first_notified_at is set
    providerStatus = 200
    const retried = await requeueDelivery(adminDb, ownerSession, inqId, ownerDeliveryId, null)
    expect('deliveryId' in retried && retried.delivery.status).toBe('sent')
    const fallbackDeliveryId = 'deliveryId' in retried ? retried.deliveryId : ''

    const [fallbackRow] = await platformQuery<{ status: string; sent_at: string | null }>(
      `SELECT status, sent_at::text AS sent_at FROM notification_delivery WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, fallbackDeliveryId],
    )
    expect(fallbackRow?.status).toBe('SENT')
    expect(fallbackRow?.sent_at).not.toBeNull()

    const [afterRetrySent] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, inqId],
    )
    expect(afterRetrySent?.first_notified_at).toBe(fallbackRow?.sent_at)

    // 3. Later SENT on admin's escalation alert and DELIVERED receipt do not overwrite earlier first_notified_at
    await platformQuery(`SELECT pg_sleep(0.02)`)
    const laterSent = await dispatchQueuedAlert(adminDb, adminSession, adminDeliveryId)
    expect(laterSent.status).toBe('SENT')
    await platformQuery(`UPDATE notification_delivery SET status = 'DELIVERED', delivered_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
      TENANT_A,
      adminDeliveryId,
    ])

    const [afterLaterSent] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_A, inqId],
    )
    expect(afterLaterSent?.first_notified_at).toBe(fallbackRow?.sent_at)

    // 4. Cross-tenant safety: a Tenant A notification referencing Tenant B's inquiry UUID never touches Tenant B's row
    const spoofNotifId = randomUUID()
    const spoofDelivId = randomUUID()
    await platformQuery(
      `INSERT INTO notification (id, tenant_id, user_id, template_key, event_type, payload, dedupe_key)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'inquiry.received', 'inquiry.received', jsonb_build_object('inquiryId', $4::text), $5)`,
      [spoofNotifId, TENANT_A, OWNER_A, peerTenantInqId, `spoof:${peerTenantInqId}`],
    )
    await platformQuery(
      `INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'EMAIL', $4)`,
      [spoofDelivId, TENANT_A, spoofNotifId, `${spoofNotifId}:EMAIL`],
    )
    expect((await dispatchQueuedAlert(adminDb, ownerSession, spoofDelivId)).status).toBe('SENT')

    const [peerAfter] = await platformQuery<{ first_notified_at: string | null }>(
      `SELECT first_notified_at::text AS first_notified_at FROM inquiry WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [TENANT_B, peerTenantInqId],
    )
    expect(peerAfter?.first_notified_at).toBeNull()
  })

  it('backfills pre-existing inquiries with historical SENT/DELIVERED deliveries during migration while leaving FAILED/QUEUED/test/cross-tenant untouched', async () => {
    const allMigrations = loadMigrations()
    const pre1352 = allMigrations.filter((f) => !f.name.startsWith('1352_'))
    const { driver, close } = await createEmptyPglite()
    try {
      await migrateUp(driver, { files: pre1352 })

      const tA = id(101)
      const tB = id(102)
      const uA = id(111)
      const inqSentCamel = id(201)
      const inqDeliveredSnake = id(202)
      const inqDedupeOnly = id(203)
      const inqFailedQueued = id(204)
      const inqTestProbe = id(205)
      const inqOtherTenant = id(206)
      const inqAlreadyEarlier = id(207)

      await driver.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES
             ($1::uuid, 'hist-a', 'Hist A', '历史甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
             ($2::uuid, 'hist-b', 'Hist B', '历史乙', 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tA, tB],
        )
        await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, 'hist-a@example.com', 'Hist A')`, [uA])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tA, uA])

        await tx.query(
          `INSERT INTO inquiry (id, tenant_id, channel, message, is_test, first_notified_at)
           VALUES
             ($1::uuid, $8::uuid, 'WEB_FORM', 'camel payload sent', false, NULL),
             ($2::uuid, $8::uuid, 'WEB_FORM', 'snake payload delivered', false, NULL),
             ($3::uuid, $8::uuid, 'WEB_FORM', 'dedupe key sent', false, NULL),
             ($4::uuid, $8::uuid, 'WEB_FORM', 'failed and queued only', false, NULL),
             ($5::uuid, $8::uuid, 'WEB_FORM', 'synthetic probe', true, NULL),
             ($6::uuid, $9::uuid, 'WEB_FORM', 'tenant B untouched', false, NULL),
             ($7::uuid, $8::uuid, 'WEB_FORM', 'already notified earlier', false, '2026-12-20T01:00:00Z'::timestamptz)`,
          [inqSentCamel, inqDeliveredSnake, inqDedupeOnly, inqFailedQueued, inqTestProbe, inqOtherTenant, inqAlreadyEarlier, tA, tB],
        )

        const seedDelivery = async (opts: {
          dedupeKey: string
          payload: Record<string, unknown>
          status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED'
          sentAt?: string
        }) => {
          const nRes = await tx.query<{ id: string }>(
            `INSERT INTO notification (tenant_id, user_id, template_key, event_type, payload, dedupe_key)
             VALUES ($1::uuid, $2::uuid, 'inquiry.received', 'inquiry.received', $3::jsonb, $4)
             RETURNING id`,
            [tA, uA, JSON.stringify(opts.payload), opts.dedupeKey],
          )
          const nId = nRes.rows[0]?.id
          if (!nId) throw new Error('failed to insert notification fixture')
          const dRes = await tx.query<{ id: string }>(
            `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
             VALUES ($1::uuid, $2::uuid, 'EMAIL', $3)
             RETURNING id`,
            [tA, nId, `${opts.dedupeKey}:EMAIL`],
          )
          const dId = dRes.rows[0]?.id
          if (!dId) throw new Error('failed to insert delivery fixture')
          if (opts.status === 'SENT') {
            await tx.query(`UPDATE notification_delivery SET status = 'SENT', sent_at = $2::timestamptz WHERE id = $1::uuid`, [
              dId,
              opts.sentAt ?? '2026-12-20T03:00:00Z',
            ])
          } else if (opts.status === 'DELIVERED') {
            await tx.query(
              `UPDATE notification_delivery SET status = 'DELIVERED', sent_at = $2::timestamptz, delivered_at = $2::timestamptz + interval '5 seconds' WHERE id = $1::uuid`,
              [dId, opts.sentAt ?? '2026-12-20T04:00:00Z'],
            )
          } else if (opts.status === 'FAILED') {
            await tx.query(`UPDATE notification_delivery SET status = 'FAILED', error_code = 'smtp_err' WHERE id = $1::uuid`, [dId])
          }
        }

        await seedDelivery({ dedupeKey: 'hist-camel-late', payload: { inquiryId: inqSentCamel }, status: 'SENT', sentAt: '2026-12-20T03:10:00Z' })
        await seedDelivery({ dedupeKey: 'hist-camel-early', payload: { inquiryId: inqSentCamel }, status: 'SENT', sentAt: '2026-12-20T03:00:00Z' })
        await seedDelivery({
          dedupeKey: 'hist-snake',
          payload: { inquiry_id: inqDeliveredSnake },
          status: 'DELIVERED',
          sentAt: '2026-12-20T04:00:00Z',
        })
        await seedDelivery({
          dedupeKey: `inquiry.received:${inqDedupeOnly}`,
          payload: {},
          status: 'SENT',
          sentAt: '2026-12-20T05:00:00Z',
        })
        await seedDelivery({ dedupeKey: 'hist-failed', payload: { inquiryId: inqFailedQueued }, status: 'FAILED' })
        await seedDelivery({ dedupeKey: 'hist-queued', payload: { inquiryId: inqFailedQueued }, status: 'QUEUED' })
        await seedDelivery({ dedupeKey: 'hist-probe', payload: { inquiryId: inqTestProbe }, status: 'SENT', sentAt: '2026-12-20T06:00:00Z' })
        await seedDelivery({ dedupeKey: 'hist-cross', payload: { inquiryId: inqOtherTenant }, status: 'SENT', sentAt: '2026-12-20T07:00:00Z' })
        await seedDelivery({ dedupeKey: 'hist-already', payload: { inquiryId: inqAlreadyEarlier }, status: 'SENT', sentAt: '2026-12-20T08:00:00Z' })
      })

      // Apply remaining migrations (including 1352_a6_inquiry_first_notified_at.sql)
      await migrateUp(driver, { files: allMigrations })

      const rows = await driver.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (
          await tx.query<{ id: string; epoch: number | null }>(
            `SELECT id, extract(epoch FROM first_notified_at)::bigint AS epoch
               FROM inquiry
              ORDER BY id`,
          )
        ).rows
      })
      const byId = new Map(rows.map((r) => [r.id, r.epoch === null ? null : Number(r.epoch)]))

      expect(byId.get(inqSentCamel)).toBe(Date.parse('2026-12-20T03:00:00Z') / 1000)
      expect(byId.get(inqDeliveredSnake)).toBe(Date.parse('2026-12-20T04:00:00Z') / 1000)
      expect(byId.get(inqDedupeOnly)).toBe(Date.parse('2026-12-20T05:00:00Z') / 1000)
      expect(byId.get(inqFailedQueued)).toBeNull()
      expect(byId.get(inqTestProbe)).toBeNull()
      expect(byId.get(inqOtherTenant)).toBeNull()
      expect(byId.get(inqAlreadyEarlier)).toBe(Date.parse('2026-12-20T01:00:00Z') / 1000)
    } finally {
      await close()
    }
  }, 120_000)
})
