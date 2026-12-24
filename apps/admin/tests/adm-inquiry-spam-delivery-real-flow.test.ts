// D1-04 / D2-03 / D2-09 / D2-10 / D3-10 / A6-06: quarantine review, spam marking and undo, delivery resend and
// step-up verified export, driven through the route handlers against the migrated database.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listInquiries } from '@/app/api/merchant/inquiries/route'
import { GET as listSuppressions } from '@/app/api/merchant/suppressions/route'
import { parseQuarantineListPayload } from '@/app/inquiries/rules/inquiry-rules-model'
import { normalizeInquiryDeliveries, normalizeInquiryEvents } from '@/app/inquiries/studio/inquiry-studio-model'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const INQ = 'merchant/inquiries/[inquiryId]'

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** Loaded by path so that one missing route fails its own cases, not the whole file. */
async function handler(route: string, method: 'GET' | 'POST'): Promise<Handler> {
  const file = `../src/app/api/${route}/route.ts`
  const mod = (await import(/* @vite-ignore */ file).catch((cause: unknown) => {
    throw new Error(`route /api/${route} could not be loaded`, { cause })
  })) as Record<string, Handler | undefined>
  const fn = mod[method]
  if (!fn) throw new Error(`route /api/${route} has no ${method} handler`)
  return fn
}

async function call(who: Session | null, route: string, params: Record<string, string>, body: unknown, headers: Record<string, string> = {}) {
  const fn = await handler(route, 'POST')
  ctx.session = who
  const path = route.replace(/\[(\w+)\]/g, (_all, key: string) => params[key] ?? '')
  const res = await fn(
    new Request(`${ORIGIN}/api/${path}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  )
  return { status: res.status, body: (await res.json()) as Json }
}

const release = (who: Session | null, inquiryId: string, body: unknown = { sourceBox: 'quarantine', targetBox: 'inbox' }) =>
  call(who, `${INQ}/release`, { inquiryId }, body)
const spam = (who: Session | null, inquiryId: string, body: unknown = { mode: 'ARCHIVE_ONLY', reasonCode: 'PHISHING_SCAM', blockTarget: null, note: '' }) =>
  call(who, `${INQ}/spam`, { inquiryId }, body)
const undoSpam = (who: Session | null, inquiryId: string) => call(who, `${INQ}/spam/undo`, { inquiryId }, {})
const resend = (who: Session | null, inquiryId: string, deliveryId: string, body: unknown = { mode: 'original' }) =>
  call(who, `${INQ}/deliveries/[deliveryId]/resend`, { inquiryId, deliveryId }, body)
const retry = (who: Session | null, inquiryId: string, deliveryId: string) =>
  call(who, `${INQ}/deliveries/[deliveryId]/retry`, { inquiryId, deliveryId }, { channel: 'email' })
const blockEmail = (email: string) => ({ mode: 'BLOCK_SENDER_EMAIL', reasonCode: 'PHISHING_SCAM', blockTarget: email, note: '' })

describe('inquiry quarantine, spam, delivery resend and export', () => {
  let tdb: TestDb
  const A: Record<'owner' | 'sales' | 'viewer' | 'editor', Session> = {} as never
  let ownerB: Session
  let ownerE: Session
  let salesE: Session

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(slug: string, roles: string[], ownOnly = false): Promise<Session[]> {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE', $2) RETURNING id`,
      [slug, ownOnly],
    )
    const out: Session[] = []
    for (const role of roles) {
      const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [
        `${role.toLowerCase()}@${slug}.test`,
        `${slug} ${role}`,
      ])
      const session = { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [session.tenantId, session.userId, role])
      out.push(session)
    }
    return out
  }

  /** One inquiry with its own buyer, so that cases never share a suppression entry. */
  async function inquiry(owner: Session, over: { status?: string; assignee?: string; score?: number; reasons?: string[]; isTest?: boolean } = {}) {
    const id = randomUUID()
    const email = `buyer-${id.slice(0, 8)}@lumen-trade.example`
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, message, status, assignee_id, spam_score, spam_reasons, is_test)
       VALUES ($1, $2, 'MANUAL', $3, $4, '+4917044019200', 'Lumen Trade', 'DE', 'Need 500 LED panels', $5, $6, $7, $8::jsonb, $9)`,
      [
        id,
        owner.tenantId,
        `Buyer ${id.slice(0, 8)}`,
        email,
        over.status ?? 'NEW',
        over.assignee ?? null,
        over.score ?? null,
        over.reasons ? JSON.stringify(over.reasons) : null,
        over.isTest ?? false,
      ],
    )
    return { id, email }
  }

  async function failedReply(owner: Session, inq: { id: string; email: string }, status: 'QUEUED' | 'FAILED' = 'FAILED') {
    const id = randomUUID()
    const [draft] = await sql<{ id: string }>(
      `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, subject, body, created_by)
       VALUES ($1, $2, 'USER', 'SHORT', 'en', 'Your LED panels', 'Our offer follows.', $3) RETURNING id`,
      [owner.tenantId, inq.id, owner.userId],
    )
    await sql(
      `INSERT INTO outbound_message (id, tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
       VALUES ($1, $2, $3, $4, 'REPLY', 'inquiries@a.platform-mail.example', $5, 'Your LED panels', 'Our offer follows.', $6, $7, now())`,
      [id, owner.tenantId, inq.id, draft?.id, inq.email, `fixture:${id}`, owner.userId],
    )
    if (status === 'FAILED') await sql(`UPDATE outbound_message SET status = 'FAILED', failure_reason = 'smtp timeout' WHERE id = $1`, [id])
    return id
  }

  const mailsOf = (inquiryId: string) =>
    sql<{ id: string; status: string; to_email: string; subject: string; body_text: string; approved_by: string }>(
      'SELECT id, status, to_email, subject, body_text, approved_by FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at, id',
      [inquiryId],
    )
  const statusOf = async (id: string) => (await sql<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [id]))[0]?.status
  const suppressed = (email: string) => sql<{ tenant_id: string; reason: string }>('SELECT tenant_id, reason FROM suppression_list WHERE email = $1', [email])
  const statusChanges = async (id: string) =>
    (
      await sql<{ from: string; to: string }>(
        `SELECT payload->>'from' AS "from", payload->>'to' AS "to" FROM inquiry_event WHERE inquiry_id = $1 AND type = 'STATUS_CHANGE' ORDER BY created_at, id`,
        [id],
      )
    ).map((e) => `${e.from}>${e.to}`)

  async function getJson(who: Session, fn: (request: Request) => Promise<Response>, path: string) {
    ctx.session = who
    const res = await fn(new Request(`${ORIGIN}/api/merchant/${path}`))
    return { status: res.status, body: (await res.json()) as Json }
  }
  const quarantine = (who: Session) => getJson(who, listInquiries, 'inquiries?box=quarantine')
  /** What the rules page shows after a reload. */
  async function quarantineIds(who: Session) {
    const res = await quarantine(who)
    expect(res.status).toBe(200)
    const parsed = parseQuarantineListPayload(res.body)
    if (!parsed.ok) throw new Error('the rules page would reject this quarantine payload')
    return parsed.items.map((i) => i.rawId)
  }
  async function shownStatus(who: Session, inquiryId: string) {
    ctx.session = who
    const res = await readInquiry(new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryId}`), { params: Promise.resolve({ inquiryId }) })
    expect(res.status).toBe(200)
    return ((await res.json()) as { inquiry: { status: string } }).inquiry.status
  }
  async function telemetry(who: Session, inquiryId: string, kind: 'deliveries' | 'events') {
    const fn = await handler(`${INQ}/${kind}`, 'GET')
    ctx.session = who
    const res = await fn(new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryId}/${kind}`), { params: Promise.resolve({ inquiryId }) })
    expect(res.status).toBe(200)
    return (await res.json()) as Json
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-inquiry-export-secret-0123456789')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const [owner, sales, viewer, editor] = await workspace('inq-a', ['OWNER', 'SALES', 'VIEWER', 'EDITOR'], true)
    Object.assign(A, { owner, sales, viewer, editor })
    ownerB = (await workspace('inq-b', ['OWNER']))[0] as Session
    ;[ownerE, salesE] = (await workspace('inq-e', ['OWNER', 'SALES'])) as [Session, Session]
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe('quarantine list', () => {
    it('returns the stored spam verdicts of this workspace in the form the rules page accepts', async () => {
      const held = await inquiry(A.owner, { status: 'SPAM', score: 0.82, reasons: ['honeypot_triggered'] })
      const normal = await inquiry(A.owner)
      const probe = await inquiry(A.owner, { status: 'SPAM', isTest: true })
      const foreign = await inquiry(ownerB, { status: 'SPAM', score: 0.9 })

      const res = await quarantine(A.owner)
      expect(res.status).toBe(200)
      const parsed = parseQuarantineListPayload(res.body)
      if (!parsed.ok) throw new Error('the rules page would reject this quarantine payload')
      expect(parsed.items.find((i) => i.rawId === held.id)).toMatchObject({
        riskScore: 82,
        riskTier: 'HIGH',
        hitReasonCode: 'HONEYPOT_TRIGGERED',
        sourceRegion: 'DE',
      })
      const ids = parsed.items.map((i) => i.rawId)
      expect(ids).not.toContain(normal.id)
      expect(ids).not.toContain(probe.id)
      expect(ids).not.toContain(foreign.id)
      expect(await quarantineIds(ownerB)).toEqual([foreign.id])
    })

    it('follows the inquiry permissions: own rows for limited SALES, no contact details for VIEWER, 403 for EDITOR', async () => {
      const mine = await inquiry(A.owner, { status: 'SPAM', assignee: A.sales.userId })
      const other = await inquiry(A.owner, { status: 'SPAM' })
      expect(await quarantineIds(A.sales)).toEqual([mine.id])

      expect(await quarantineIds(A.viewer)).toContain(other.id)
      const seenByViewer = JSON.stringify((await quarantine(A.viewer)).body)
      expect(seenByViewer).not.toContain(other.email)
      expect(seenByViewer).not.toContain('+4917044019200')

      expect((await quarantine(A.editor)).status).toBe(403)
    })
  })

  describe('release', () => {
    it('moves a quarantined inquiry back to the inbox once', async () => {
      const held = await inquiry(A.owner, { status: 'SPAM', score: 0.7 })
      const res = await release(A.owner, held.id)
      expect(res).toMatchObject({ status: 200, body: { released: true } })

      expect(await shownStatus(A.owner, held.id)).toBe('NEW')
      expect(await quarantineIds(A.owner)).not.toContain(held.id)
      expect((await release(A.owner, held.id)).status).toBe(409)
      expect(await statusChanges(held.id)).toEqual(['SPAM>NEW'])
    })
  })

  describe('mark as spam and undo', () => {
    it('archives, survives a re-read, records one change on repeat, and undo restores it', async () => {
      const inq = await inquiry(A.owner, { status: 'IN_PROGRESS' })
      const marked = await spam(A.owner, inq.id)
      expect(marked).toMatchObject({ status: 200, body: { spamAction: { id: expect.any(String), undoAvailable: true } } })
      expect((await spam(A.owner, inq.id)).status).toBe(200)
      expect(await shownStatus(A.owner, inq.id)).toBe('SPAM')
      expect(await statusChanges(inq.id)).toEqual(['IN_PROGRESS>SPAM'])
      expect(await suppressed(inq.email)).toEqual([])

      expect(await undoSpam(A.owner, inq.id)).toMatchObject({ status: 200, body: { restored: true, status: 'NEW' } })
      expect(await shownStatus(A.owner, inq.id)).toBe('NEW')
      expect((await undoSpam(A.owner, inq.id)).status).toBe(409)
      expect(await statusChanges(inq.id)).toEqual(['IN_PROGRESS>SPAM', 'SPAM>NEW'])
    })

    it('blocking the sender stores one suppression entry that undo takes back', async () => {
      const inq = await inquiry(A.owner)
      expect((await spam(A.owner, inq.id, blockEmail(inq.email))).status).toBe(200)
      expect((await spam(A.owner, inq.id, blockEmail(inq.email))).status).toBe(200)
      expect(await suppressed(inq.email)).toEqual([{ tenant_id: A.owner.tenantId, reason: 'MANUAL' }])
      const shown = (await getJson(A.owner, listSuppressions, 'suppressions')).body as { items: { maskedHint: string }[] }
      expect(shown.items.some((i) => i.maskedHint === 'bu***@lumen-trade.example')).toBe(true)

      expect((await undoSpam(A.owner, inq.id)).status).toBe(200)
      expect(await suppressed(inq.email)).toEqual([])
    })

    it('undo keeps an entry the merchant had added before', async () => {
      const inq = await inquiry(A.owner)
      await sql(`INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ($1, $2, 'MANUAL', $3)`, [
        A.owner.tenantId,
        inq.email,
        A.owner.userId,
      ])
      expect((await spam(A.owner, inq.id, blockEmail(inq.email))).status).toBe(200)
      expect((await undoSpam(A.owner, inq.id)).status).toBe(200)
      expect(await suppressed(inq.email)).toHaveLength(1)
    })

    it('blocking a domain adds nothing to the do-not-send list, which holds single addresses', async () => {
      const inq = await inquiry(A.owner)
      const res = await spam(A.owner, inq.id, { mode: 'BLOCK_SENDER_DOMAIN', reasonCode: 'PHISHING_SCAM', blockTarget: 'lumen-trade.example', note: '' })
      expect(res.status).toBe(200)
      expect(await statusOf(inq.id)).toBe('SPAM')
      expect(await suppressed(inq.email)).toEqual([])
      expect((await undoSpam(A.owner, inq.id)).status).toBe(200)
    })

    it('confirming spam in the quarantine box clears it from the box and can suppress the sender', async () => {
      const held = await inquiry(A.owner, { status: 'SPAM', score: 0.9 })
      const res = await spam(A.owner, held.id, { sourceBox: 'quarantine', confirmSpam: true, addToSuppression: true })
      expect(res).toMatchObject({
        status: 200,
        body: { confirmedSpam: true, suppressionAdded: true, suppression: { maskedHint: 'bu***@lumen-trade.example', reason: 'SPAM_COMPLAINT' } },
      })
      expect(JSON.stringify(res.body)).not.toContain(held.email)
      expect(await suppressed(held.email)).toHaveLength(1)
      expect(await shownStatus(A.owner, held.id)).toBe('SPAM')
      expect(await quarantineIds(A.owner)).not.toContain(held.id)

      const plain = await inquiry(A.owner, { status: 'SPAM', score: 0.9 })
      const noBlock = await spam(A.owner, plain.id, { sourceBox: 'quarantine', confirmSpam: true, addToSuppression: false })
      expect(noBlock).toMatchObject({ status: 200, body: { confirmedSpam: true, suppressionAdded: false } })
      expect(await suppressed(plain.email)).toEqual([])
    })
  })

  describe('resend and retry of a failed delivery', () => {
    it('queues the same reply once, however often resend and retry are pressed', async () => {
      const inq = await inquiry(A.owner, { status: 'IN_PROGRESS' })
      const failed = await failedReply(A.owner, inq)
      const first = await resend(A.owner, inq.id, failed)
      expect(first).toMatchObject({ status: 200, body: { deliveryId: expect.any(String), targetEmail: inq.email } })
      expect(first.body.deliveryId).not.toBe(failed)

      const again = await resend(A.owner, inq.id, failed)
      const viaStudio = await retry(A.owner, inq.id, failed)
      expect(again).toMatchObject({ status: 200, body: { deliveryId: first.body.deliveryId } })
      expect(viaStudio).toMatchObject({ status: 200, body: { delivery: { id: first.body.deliveryId } } })

      const mails = await mailsOf(inq.id)
      expect(mails).toHaveLength(2)
      expect(mails.find((m) => m.id === failed)?.status).toBe('FAILED')
      expect(mails.find((m) => m.id === first.body.deliveryId)).toMatchObject({
        status: 'QUEUED',
        to_email: inq.email,
        subject: 'Your LED panels',
        body_text: 'Our offer follows.',
        approved_by: A.owner.userId,
      })
    })

    it('sends to the fallback address when one is given and refuses an invalid one', async () => {
      const inq = await inquiry(A.owner, { status: 'IN_PROGRESS' })
      const failed = await failedReply(A.owner, inq)
      expect((await resend(A.owner, inq.id, failed, { mode: 'fallback', fallbackEmail: 'not-an-email' })).status).toBe(400)
      expect((await resend(A.owner, inq.id, failed, { mode: 'fallback' })).status).toBe(400)
      expect((await resend(A.owner, inq.id, failed, { mode: 'somewhere' })).status).toBe(400)
      expect(await mailsOf(inq.id)).toHaveLength(1)

      const res = await resend(A.owner, inq.id, failed, { mode: 'fallback', fallbackEmail: 'duty@merchant-team.example' })
      expect(res).toMatchObject({ status: 200, body: { targetEmail: 'duty@merchant-team.example' } })
      expect((await mailsOf(inq.id)).map((m) => `${m.status} ${m.to_email}`).sort()).toEqual([`FAILED ${inq.email}`, 'QUEUED duty@merchant-team.example'])
    })

    it("re-queues the member's own failed alert once and leaves a colleague's alert alone", async () => {
      const inq = await inquiry(A.owner)
      const alertFor = async (who: Session) => {
        const [note] = await sql<{ id: string }>(
          `INSERT INTO notification (tenant_id, user_id, template_key, event_type, payload, dedupe_key)
           VALUES ($1, $2, 'inquiry.received', 'inquiry.received', jsonb_build_object('inquiry_id', $3::text), $4) RETURNING id`,
          [who.tenantId, who.userId, inq.id, `alert-${who.userId}-${inq.id}`],
        )
        const [row] = await sql<{ id: string }>(
          `INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key) VALUES ($1, $2, 'EMAIL', $3) RETURNING id`,
          [who.tenantId, note?.id, `alert-mail-${note?.id}`],
        )
        await sql(`UPDATE notification_delivery SET status = 'FAILED', attempts = 1, error_code = 'timeout' WHERE id = $1`, [row?.id])
        return row?.id ?? ''
      }
      const mine = await alertFor(A.owner)
      const colleague = await alertFor(A.viewer)

      const first = await retry(A.owner, inq.id, mine)
      expect(first).toMatchObject({ status: 200, body: { delivery: { id: expect.any(String) } } })
      expect((await resend(A.owner, inq.id, mine)).status).toBe(200)
      expect((await retry(A.owner, inq.id, colleague)).status).toBe(404)

      const queued = await sql<{ fallback_of_id: string; channel: string }>(
        `SELECT d.fallback_of_id, d.channel FROM notification_delivery d JOIN notification n ON n.id = d.notification_id
          WHERE n.payload->>'inquiry_id' = $1 AND d.status = 'QUEUED'`,
        [inq.id],
      )
      expect(queued).toEqual([{ fallback_of_id: mine, channel: 'EMAIL' }])
    })

    it('refuses with 409 when the delivery has not failed or the buyer must not be mailed again', async () => {
      const waiting = await inquiry(A.owner)
      const queued = await failedReply(A.owner, waiting, 'QUEUED')
      expect((await resend(A.owner, waiting.id, queued)).status).toBe(409)
      expect(await mailsOf(waiting.id)).toHaveLength(1)

      const gone = await inquiry(A.owner)
      const failed = await failedReply(A.owner, gone)
      await sql(`INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, $2, 'HARD_BOUNCE')`, [A.owner.tenantId, gone.email])
      expect((await resend(A.owner, gone.id, failed)).status).toBe(409)
      expect(await mailsOf(gone.id)).toHaveLength(1)
      // a delivery is only reachable through its own inquiry
      expect((await resend(A.owner, waiting.id, failed)).status).toBe(404)
    })

    it('gives the studio the delivery and event rows it lists', async () => {
      const inq = await inquiry(A.owner, { status: 'IN_PROGRESS' })
      const failed = await failedReply(A.owner, inq)
      await sql(`INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload) VALUES ($1, $2, 'USER', $3, 'ASSIGN', '{}'::jsonb)`, [
        A.owner.tenantId,
        inq.id,
        A.owner.userId,
      ])
      const deliveries = (await telemetry(A.owner, inq.id, 'deliveries')).deliveries as Parameters<typeof normalizeInquiryDeliveries>[0]
      expect(normalizeInquiryDeliveries(deliveries)).toMatchObject([{ id: failed, channel: 'email', status: 'failed', failureReason: 'smtp timeout' }])
      const events = (await telemetry(A.owner, inq.id, 'events')).events as Parameters<typeof normalizeInquiryEvents>[0]
      expect(normalizeInquiryEvents(events)).toHaveLength(1)
    })
  })

  describe('who may change an inquiry', () => {
    type Target = { held: string; open: string; failed: string }
    const writes: [string, (who: Session | null, t: Target) => Promise<{ status: number }>][] = [
      ['release', (who, t) => release(who, t.held)],
      ['spam', (who, t) => spam(who, t.open)],
      ['spam/undo', (who, t) => undoSpam(who, t.held)],
      ['resend', (who, t) => resend(who, t.open, t.failed)],
      ['retry', (who, t) => retry(who, t.open, t.failed)],
    ]

    it.each(writes)('%s: 401 signed out, 403 VIEWER, 404 for SALES on a colleague inquiry and for another workspace, nothing written', async (_name, write) => {
      const held = await inquiry(A.owner, { status: 'SPAM', assignee: A.owner.userId })
      const open = await inquiry(A.owner, { status: 'IN_PROGRESS', assignee: A.owner.userId })
      const target = { held: held.id, open: open.id, failed: await failedReply(A.owner, open) }
      expect((await write(null, target)).status).toBe(401)
      expect((await write(A.viewer, target)).status).toBe(403)
      expect((await write(A.sales, target)).status).toBe(404)
      expect((await write(ownerB, target)).status).toBe(404)

      expect(await statusOf(held.id)).toBe('SPAM')
      expect(await statusOf(open.id)).toBe('IN_PROGRESS')
      expect(await mailsOf(open.id)).toHaveLength(1)
      expect([...(await statusChanges(held.id)), ...(await statusChanges(open.id))]).toEqual([])
    })

    it('a limited SALES member can release, mark, undo and resend on an inquiry assigned to them', async () => {
      const held = await inquiry(A.owner, { status: 'SPAM', assignee: A.sales.userId })
      expect((await release(A.sales, held.id)).status).toBe(200)
      expect((await spam(A.sales, held.id)).status).toBe(200)
      expect((await undoSpam(A.sales, held.id)).status).toBe(200)
      expect((await resend(A.sales, held.id, await failedReply(A.sales, held))).status).toBe(200)
      expect(await shownStatus(A.sales, held.id)).toBe('NEW')
    })

    it('rejects malformed ids with 404 and malformed bodies with 400', async () => {
      const inq = await inquiry(A.owner)
      expect((await release(A.owner, 'not-a-uuid')).status).toBe(404)
      expect((await spam(A.owner, 'not-a-uuid')).status).toBe(404)
      expect((await undoSpam(A.owner, 'not-a-uuid')).status).toBe(404)
      expect((await resend(A.owner, inq.id, 'not-a-uuid')).status).toBe(404)
      for (const body of [{}, { mode: 'BLOCK_EVERYONE', reasonCode: 'PHISHING_SCAM' }, { mode: 'ARCHIVE_ONLY', reasonCode: 'BORED' }]) {
        expect(await spam(A.owner, inq.id, body)).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
      }
      expect(await statusOf(inq.id)).toBe('NEW')
    })
  })

  describe('export', () => {
    const keys = new Map<string, string>()
    const nextCode = (who: Session) => {
      vi.setSystemTime(Date.now() + 31_000)
      return computeMerchantTotpCodeAt(keys.get(who.userId) ?? '', Date.now())
    }
    const doExport = (who: Session, body: unknown, code: string) => call(who, 'exports', {}, body, { 'X-Step-Up-Code': code })
    const exportAudits = (tenantId: string) => sql(`SELECT actor_id FROM audit_log WHERE tenant_id = $1 AND action LIKE '%export%'`, [tenantId])
    let buyer: { id: string; email: string }

    beforeAll(async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const db = createEntryDb(tdb.appDriver, 'admin')
      for (const who of [ownerE, salesE]) {
        const enrolled = await enrollMerchantTotpFactorInDb(db, { userId: who.userId, accountEmail: `${who.userId}@inq.test`, env: totpEnv() })
        keys.set(who.userId, enrolled.base32Key)
        await confirmMerchantTotpFactorInDb(db, { userId: who.userId, code: nextCode(who), env: totpEnv() })
      }
      buyer = await inquiry(ownerE)
      await inquiry(ownerE, { isTest: true })
      await sql(`INSERT INTO contact (tenant_id, name, email, phone, country) VALUES ($1, 'Dana Weber', 'dana@weber-licht.example', '+4917011122233', 'DE')`, [
        ownerE.tenantId,
      ])
      await sql(`INSERT INTO product (tenant_id, sku, name_zh, slug, status) VALUES ($1, 'PANEL-60', '面板灯', 'panel-60', 'ACTIVE')`, [ownerE.tenantId])
      await sql(`INSERT INTO product (tenant_id, sku, name_zh, slug, status) VALUES ($1, 'FOREIGN-1', '别家产品', 'foreign-1', 'ACTIVE')`, [ownerB.tenantId])
    })
    afterAll(() => void vi.useRealTimers())

    it.each([
      ['INQUIRIES_LEADS', () => `Buyer ${buyer.id.slice(0, 8)}`, () => [buyer.email, '+4917044019200']],
      ['CUSTOMERS_CONTACTS', () => 'Dana Weber', () => ['dana@weber-licht.example', '+4917011122233']],
    ])('%s: returns the stored rows, masked by default and complete on request', async (scope, name, contacts) => {
      const masked = await doExport(ownerE, { scope, format: 'CSV', piiRedacted: true }, nextCode(ownerE))
      expect(masked).toMatchObject({ status: 201, body: { exportJob: { id: expect.any(String), status: 'READY', recordCount: 1 } } })
      const csv = String(masked.body.content)
      expect(csv.trim().split(/\r?\n/)).toHaveLength(2)
      for (const value of contacts()) expect(csv).not.toContain(value)

      const full = await doExport(ownerE, { scope, format: 'JSON', piiRedacted: false }, nextCode(ownerE))
      expect(full.status).toBe(201)
      expect(JSON.parse(String(full.body.content))).toHaveLength(1)
      for (const value of [name(), ...contacts()]) expect(String(full.body.content)).toContain(value)
    })

    it('exports the product catalog of this workspace only and writes one audit entry', async () => {
      const before = (await exportAudits(ownerE.tenantId)).length
      const res = await doExport(ownerE, { scope: 'PRODUCTS_CATALOG', format: 'CSV', piiRedacted: true }, nextCode(ownerE))
      expect(res).toMatchObject({ status: 201, body: { exportJob: { recordCount: 1 } } })
      expect(String(res.body.content)).toContain('PANEL-60')
      expect(String(res.body.content)).not.toContain('FOREIGN-1')
      const audits = await exportAudits(ownerE.tenantId)
      expect(audits).toHaveLength(before + 1)
      expect(audits.every((a) => a.actor_id === ownerE.userId)).toBe(true)
    })

    it('gives nothing without a fresh code, the export permission or a known dataset', async () => {
      const body = { scope: 'INQUIRIES_LEADS', format: 'CSV', piiRedacted: true }
      const before = (await exportAudits(ownerE.tenantId)).length
      const right = nextCode(ownerE)
      const wrong = right === '000000' ? '000001' : '000000'
      const refused = [
        [await doExport(ownerE, body, wrong), 401],
        [await doExport(salesE, body, nextCode(salesE)), 403],
        [await doExport(ownerE, { ...body, scope: 'WALLET' }, nextCode(ownerE)), 400],
        [await doExport(ownerE, { ...body, format: 'PDF' }, nextCode(ownerE)), 400],
        // two-step verification was never turned on for this owner
        [await doExport(A.owner, body, '123456'), 412],
      ] as const
      for (const [res, status] of refused) {
        expect(res.status).toBe(status)
        expect(res.body).not.toHaveProperty('content')
      }
      expect(await exportAudits(ownerE.tenantId)).toHaveLength(before)
    })
  })
})
