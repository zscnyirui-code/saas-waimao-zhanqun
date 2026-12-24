// Wave 13: Real PGlite integration tests for Track 2 #038 (/inquiries/notification-recovery resend)
// and Track 2 #041 (/inquiries/studio channel delivery retry) across two tenants and roles.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))

import { POST as resendRoute } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend/route'
import { POST as retryRoute } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/retry/route'
import { GET as listDeliveriesRoute } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('inquiry delivery resend & retry real PostgreSQL persistence and tenant isolation', () => {
  let tdb: TestDb
  const actors = {} as Record<'ownerA' | 'viewerA' | 'ownerB', { tenantId: string; userId: string }>
  let inquiryA = ''
  let failedNotifDeliveryA = ''
  let failedOutboundReplyA = ''

  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    state.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))

    const rowId = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''

    const tenantA = await rowId(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      ['inq-rec-a'],
    )
    const tenantB = await rowId(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      ['inq-rec-b'],
    )

    for (const [key, tenantId, role] of [
      ['ownerA', tenantA, 'OWNER'],
      ['viewerA', tenantA, 'VIEWER'],
      ['ownerB', tenantB, 'OWNER'],
    ] as const) {
      const userId = await rowId('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${key}@inq-rec.test`, key])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
      actors[key] = { tenantId, userId }
    }

    inquiryA = await rowId(
      `INSERT INTO inquiry (
         tenant_id, channel, buyer_name, buyer_company, buyer_country, buyer_email,
         language, subject, message, status, is_test, idempotency_key, consent
       ) VALUES (
         $1, 'WEB_FORM', 'Buyer Hans', 'Rhein Lighting GmbH', 'DE', 'hans@buyer.example.com',
         'en', 'LED Highbay Quote', 'Need 200 pcs 150W', 'IN_PROGRESS', false,
         'inq-rec-wave13-0001', '{"version":"v1","acceptedAt":"2026-12-24T01:00:00Z"}'::jsonb
       )`,
      [tenantA],
    )

    const notifId = await rowId(
      `INSERT INTO notification (tenant_id, user_id, template_key, event_type, payload, dedupe_key)
       VALUES ($1, $2, 'inquiry.received', 'inquiry.received', $3::jsonb, 'dedupe-inq-a-1')`,
      [tenantA, actors.ownerA.userId, JSON.stringify({ inquiry_id: inquiryA, channel: 'WEB_FORM' })],
    )

    failedNotifDeliveryA = await rowId(
      `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
       VALUES ($1, $2, 'EMAIL', 'nd-inq-a-email-1')`,
      [tenantA, notifId],
    )
    await sql(
      `UPDATE notification_delivery
          SET status = 'FAILED',
              attempts = 1,
              error_code = 'smtp_timeout',
              error = 'upstream timeout',
              failed_at = now()
        WHERE id = $1`,
      [failedNotifDeliveryA],
    )

    const draftId = await rowId(
      `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, subject, body, pending_fields, created_by)
       VALUES ($1, $2, 'USER', 'DETAILED', 'en', 'Re: LED Highbay Quote', 'Here is our 150W highbay specification.', '[]'::jsonb, $3)`,
      [tenantA, inquiryA, actors.ownerA.userId],
    )

    failedOutboundReplyA = await rowId(
      `INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
       VALUES ($1, $2, $3, 'REPLY', 'inquiries@inq-rec-a.platform-mail.example', 'Inq Rec A', 'hans@buyer.example.com', 'Re: LED Highbay Quote', 'Here is our 150W highbay specification.', 'idem-out-reply-a-0001', $4, now())`,
      [tenantA, inquiryA, draftId, actors.ownerA.userId],
    )

    await sql(`UPDATE outbound_message SET status = 'FAILED', failure_reason = 'mailbox_temp_error' WHERE id = $1`, [failedOutboundReplyA])
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  const postJson = (path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('refuses VIEWER with 403 and refuses cross-tenant Tenant B OWNER with 404', async () => {
    state.session = actors.viewerA
    const viewerRes = await retryRoute(postJson(`/api/merchant/inquiries/${inquiryA}/deliveries/${failedNotifDeliveryA}/retry`, { channel: 'email' }), {
      params: Promise.resolve({ inquiryId: inquiryA, deliveryId: failedNotifDeliveryA }),
    })
    expect(viewerRes.status).toBe(403)

    state.session = actors.ownerB
    const crossTenantRes = await resendRoute(postJson(`/api/merchant/inquiries/${inquiryA}/deliveries/${failedOutboundReplyA}/resend`, { mode: 'original' }), {
      params: Promise.resolve({ inquiryId: inquiryA, deliveryId: failedOutboundReplyA }),
    })
    expect(crossTenantRes.status).toBe(404)
  })

  it('re-queues a failed member notification_delivery via /retry and persists QUEUED + incremented attempts on reload', async () => {
    state.session = actors.ownerA
    const res = await retryRoute(postJson(`/api/merchant/inquiries/${inquiryA}/deliveries/${failedNotifDeliveryA}/retry`, { channel: 'email' }), {
      params: Promise.resolve({ inquiryId: inquiryA, deliveryId: failedNotifDeliveryA }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { id: string; status: string; attempts: number; delivery: { status: string; attempts: number } }
    expect(body).toMatchObject({ status: 'QUEUED', attempts: 2, delivery: { status: 'queued', attempts: 2 } })

    const secondTry = await retryRoute(postJson(`/api/merchant/inquiries/${inquiryA}/deliveries/${failedNotifDeliveryA}/retry`, { channel: 'email' }), {
      params: Promise.resolve({ inquiryId: inquiryA, deliveryId: failedNotifDeliveryA }),
    })
    expect(secondTry.status).toBe(409)

    const reloadRes = await listDeliveriesRoute(new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryA}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryA }),
    })
    expect(reloadRes.status).toBe(200)
    const reloadBody = (await reloadRes.json()) as { notificationDeliveries: Array<{ id: string; status: string; attempts: number }> }
    expect(reloadBody.notificationDeliveries.find((d) => d.id === body.id)).toMatchObject({
      status: 'QUEUED',
      attempts: 2,
    })
  })

  it('re-queues a failed outbound_message REPLY via /resend with fallbackEmail and persists a fresh QUEUED outbound row', async () => {
    state.session = actors.ownerA
    const res = await resendRoute(
      postJson(`/api/merchant/inquiries/${inquiryA}/deliveries/${failedOutboundReplyA}/resend`, {
        mode: 'fallback',
        fallbackEmail: 'procurement@buyer.example.com',
      }),
      {
        params: Promise.resolve({ inquiryId: inquiryA, deliveryId: failedOutboundReplyA }),
      },
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { id: string; status: string; mode: string; targetEmail: string }
    expect(body).toMatchObject({
      status: 'QUEUED',
      mode: 'fallback',
      targetEmail: 'procurement@buyer.example.com',
    })
    expect(body.id).not.toBe(failedOutboundReplyA)

    const reloadRes = await listDeliveriesRoute(new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryA}/deliveries`), {
      params: Promise.resolve({ inquiryId: inquiryA }),
    })
    const reloadBody = (await reloadRes.json()) as { outboundMessages: Array<{ id: string; status: string; toEmail: string }> }
    expect(reloadBody.outboundMessages.find((m) => m.id === body.id)).toMatchObject({
      status: 'QUEUED',
      toEmail: 'procurement@buyer.example.com',
    })
  })
})
