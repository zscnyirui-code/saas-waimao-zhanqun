// D3-04: "copy, or open it in the merchant's own mail client". A reply that leaves this way is a sent reply: the draft is
// final (reply_draft.sent_via COPY / MAILTO), the inquiry counts as answered, and no platform mail is queued.
// D3-02: "what is not in the facts becomes a field to fill in, and is marked": a text that still carries such a mark
// ([TBD] / [待确认], as the default drafts write it) must not reach the buyer. Real handlers and migrations on PGlite.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'

const ORIGIN = 'https://admin.neutral-host.test'
const ROUTE = fileURLToPath(new URL('../src/app/api/merchant/inquiries/[inquiryId]/reply-handoff/route.ts', import.meta.url))
const id = (n: number) => `44000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const VIEWER = { tenantId: id(1), userId: id(12) }
const SALES = { tenantId: id(1), userId: id(13) }
const B = { tenantId: id(2), userId: id(14) }

type Params = { params: Promise<{ inquiryId: string }> }
const at = (inquiryId: string): Params => ({ params: Promise.resolve({ inquiryId }) })
function request(method: string, body: unknown): Request {
  return new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

/** POST /api/merchant/inquiries/:id/reply-handoff { draftId, via }; 404 while the route file does not exist, as in the running app. */
async function handoff(inquiryId: string, body: unknown): Promise<Response> {
  if (!existsSync(ROUTE)) return new Response('no such route', { status: 404 })
  const route = (await import(/* @vite-ignore */ ROUTE)) as { POST: (request: Request, params: Params) => Promise<Response> }
  return route.POST(request('POST', body), at(inquiryId))
}

describe('replies that leave through the merchant own mailbox, and unfilled marks', () => {
  let tdb: TestDb
  let next = 100
  const platform = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  async function inquiry(): Promise<string> {
    const inquiryId = id(next++)
    await platform(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message) VALUES ('${inquiryId}', '${A.tenantId}', 'MANUAL', 'buyer@x.example', 'hi')`,
    )
    return inquiryId
  }
  async function draft(inquiryId: string, body: string, pendingFields: unknown[] = []): Promise<string> {
    ctx.session = A
    const res = await PUT(request('PUT', { language: 'en', subject: 'Re: pumps', body, pendingFields }), at(inquiryId))
    expect(res.status).toBe(200)
    return (await res.json()).draft.id
  }
  const stored = async (inquiryId: string) =>
    (
      await platform<Record<string, unknown>>(`SELECT d.status, d.sent_via, d.sent_by, i.status AS inquiry, i.first_replied_at IS NOT NULL AS answered,
          (SELECT count(*)::int FROM inquiry_event e WHERE e.inquiry_id = i.id AND e.type = 'REPLY_SENT') AS events,
          (SELECT count(*)::int FROM outbound_message o WHERE o.inquiry_id = i.id) AS mails
        FROM inquiry i JOIN reply_draft d ON d.inquiry_id = i.id WHERE i.id = '${inquiryId}'`)
    )[0]
  const UNSENT = { status: 'DRAFT', sent_via: null, sent_by: null, inquiry: 'NEW', answered: false, events: 0, mails: 0 }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', '')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await platform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status, sales_sees_own_inquiries_only) VALUES
      ('${A.tenantId}', 'own-mail-a', 'A', 'A', 'CN', 'ONBOARDING', true), ('${B.tenantId}', 'own-mail-b', 'B', 'B', 'CN', 'ONBOARDING', false)`)
    await platform(`INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'o@a.example', 'O'), ('${VIEWER.userId}', 'v@a.example', 'V'),
      ('${SALES.userId}', 's@a.example', 'S'), ('${B.userId}', 'o@b.example', 'O')`)
    await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'),
      ('${A.tenantId}', '${VIEWER.userId}', 'VIEWER', 'ACTIVE'), ('${A.tenantId}', '${SALES.userId}', 'SALES', 'ACTIVE'),
      ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE')`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it.each(['COPY', 'MAILTO'] as const)('records a reply taken out by %s once, also when platform sending is paused', async (via) => {
    const inquiryId = await inquiry()
    const draftId = await draft(inquiryId, 'Our price is USD 18.50.')
    await platform(`INSERT INTO inquiry_setting (tenant_id, sending_paused_at, sending_pause_reason) VALUES ('${A.tenantId}', now(), 'PLATFORM')`)
    try {
      for (let n = 0; n < 3; n++) expect((await handoff(inquiryId, { draftId, via })).status).toBe(200)
    } finally {
      await platform(`DELETE FROM inquiry_setting WHERE tenant_id = '${A.tenantId}'`)
    }
    expect(await stored(inquiryId)).toEqual({
      status: 'SENT',
      sent_via: via,
      sent_by: A.userId,
      inquiry: 'IN_PROGRESS',
      answered: true,
      events: 1,
      mails: 0,
    })
  })

  it('refuses a draft with open fields, an unknown way out, a viewer, another salesperson and another workspace', async () => {
    const inquiryId = await inquiry()
    const draftId = await draft(inquiryId, 'Price follows.', [{ key: 'price', kind: 'PRICE', label: 'Price' }])
    expect((await handoff(inquiryId, { draftId, via: 'COPY' })).status).toBe(409)
    await draft(inquiryId, 'Our price is USD 18.50.')
    expect((await handoff(inquiryId, { draftId, via: 'PLATFORM' })).status).toBe(400)
    for (const [who, status] of [
      [VIEWER, 403],
      [SALES, 403],
      [B, 404],
    ] as const) {
      ctx.session = who
      const res = await handoff(inquiryId, { draftId, via: 'COPY' })
      expect(res.status).toBe(status)
      // the app's own answer, not a missing address
      expect(res.headers.get('content-type')).toContain('application/json')
    }
    expect(await stored(inquiryId)).toEqual(UNSENT)
  })

  it.each(['Thank you for your inquiry. Unit price: [TBD].', '感谢您的询盘。单价：[待确认]。'])(
    'does not send a text that still says a value is open: %s',
    async (body) => {
      const inquiryId = await inquiry()
      // the member pressed "commercial fields verified" without filling in the text
      const draftId = await draft(inquiryId, body)
      const send = () => SEND(request('POST', { draftId, idempotencyKey: `open-mark-key-${inquiryId}` }), at(inquiryId))
      expect((await send()).status).toBe(409)
      expect(await stored(inquiryId)).toEqual(UNSENT)

      await draft(inquiryId, 'Thank you for your inquiry. Unit price: USD 18.50.')
      expect((await send()).status).toBe(200)
      expect(await stored(inquiryId)).toMatchObject({ status: 'SENT', sent_via: 'PLATFORM', mails: 1 })
    },
  )
})
