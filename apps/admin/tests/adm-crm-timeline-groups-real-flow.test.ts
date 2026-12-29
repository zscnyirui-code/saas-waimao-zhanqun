// D4-03 / D4-05: the contact page timeline reads replies, payments and notes from the stored rows, and contacts can be
// grouped by country, category and level. Real handlers, migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST as addNote } from '@/app/api/crm/contacts/[contactId]/notes/route'
import { GET as readContact, PATCH as tagContact } from '@/app/api/crm/contacts/[contactId]/route'
import { GET as listContacts } from '@/app/api/crm/contacts/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('D4-03 timeline and D4-05 groups', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let a: Member
  let b: Member
  let viewer: Member
  let contactId: string

  const params = (id: string) => ({ params: Promise.resolve({ contactId: id }) })
  const send = (method: string, path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const detail = async (who: Member) => {
    browser.session = who
    return readContact(new Request(`${ORIGIN}/api/crm/contacts/${contactId}`), params(contactId))
  }
  const list = async (who: Member, query = '') => {
    browser.session = who
    return (await (await listContacts(new Request(`${ORIGIN}/api/crm/contacts${query}`))).json()) as {
      total: number
      items: { id: string; category: string; level: string; tags: string[] }[]
      groups: Record<'countries' | 'categories' | 'levels', { value: string; count: number }[]>
    }
  }
  const tag = (who: Member, body: unknown) => {
    browser.session = who
    return tagContact(send('PATCH', `/api/crm/contacts/${contactId}`, body), params(contactId))
  }
  const note = (who: Member, text: string) => {
    browser.session = who
    return addNote(send('POST', `/api/crm/contacts/${contactId}/notes`, { note: text }), params(contactId))
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
      const user = (email: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
      const owner = async (slug: string) => {
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const userId = await user(`owner@${slug}.test`)
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        return { tenantId, userId }
      }
      a = await owner('acme')
      b = await owner('other')
      viewer = { tenantId: a.tenantId, userId: await user('viewer@acme.test') }
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [viewer.tenantId, viewer.userId])

      const t = a.tenantId
      // Sending a quote is checked against the signed-in member.
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [t, a.userId])
      contactId = await id("INSERT INTO contact (tenant_id, name, email, country) VALUES ($1, 'Clara', 'clara@zeta.test', 'DE') RETURNING id", [t])
      await tx.query("INSERT INTO contact (tenant_id, name, email, country) VALUES ($1, 'Noor', 'noor@beta.test', 'AE')", [t])
      const inquiryId = await id(
        `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key, received_at)
         VALUES ($1, $2, 'EMAIL', 'Clara', 'clara@zeta.test', 'Need 500 panels', 'idem-d4-timeline-inquiry', now() - interval '3 days') RETURNING id`,
        [t, contactId],
      )
      const draftId = await id(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
         VALUES ($1, $2, 'USER', 'en', 'Re: panels', 'We can ship in 4 weeks', $3) RETURNING id`,
        [t, inquiryId, a.userId],
      )
      await tx.query("UPDATE reply_draft SET status = 'SENT', sent_via = 'COPY', sent_by = $2 WHERE id = $1", [draftId, a.userId])
      // As the quote pages create it: linked to the inquiry, contact_id left empty.
      const quoteId = await id("INSERT INTO quote (tenant_id, kind, currency, inquiry_id) VALUES ($1, 'PROFORMA', 'USD', $2) RETURNING id", [t, inquiryId])
      await tx.query(
        "INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel', 1, 120000, 'MANUAL')",
        [t, quoteId],
      )
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = $1`,
        [quoteId, a.userId],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"Fixture"}')`, [t, quoteId])
      await tx.query('SET CONSTRAINTS quote_issued_has_version IMMEDIATE')
      await tx.query('SET LOCAL ROLE app_platform')
      const planId = await id(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones, created_by)
         VALUES ($1, $2, 'USD', 120000, '[{"seq":1,"kind":"CUSTOM","label":"Deposit","amount_minor":120000}]', $3) RETURNING id`,
        [t, quoteId, a.userId],
      )
      await tx.query("INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.d4.invalid', 'D4')")
      const linkId = await id(
        "INSERT INTO payment_link (tenant_id, kind, label, url, created_by) VALUES ($1, 'URL', 'Link', 'https://pay.d4.invalid/x', $2) RETURNING id",
        [t, a.userId],
      )
      await tx.query(
        `INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id,
           currency, amount_minor, expires_at, idempotency_key, created_by)
         VALUES ($1, $2, $3, 1, 'CUSTOM', 'Deposit', 'PAYMENT_LINK', $4, 'USD', 120000, now() + interval '14 days', 'idem-d4-timeline-payment', $5)`,
        [t, planId, quoteId, linkId, a.userId],
      )
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('shows the inquiry, reply, quote, payment and an added note in time order', async () => {
    expect((await note(a, 'Called her; sample on Friday')).status).toBe(201)
    const body = (await (await detail(a)).json()) as Record<string, { occurredAtIso: string; summary: string }[]>
    expect(body.inquiries).toHaveLength(1)
    expect(body.replies).toEqual([expect.objectContaining({ subject: 'Re: panels', summary: 'We can ship in 4 weeks', sentVia: 'COPY' })])
    expect(body.quotes).toHaveLength(1)
    expect(body.payments).toEqual([expect.objectContaining({ label: 'Deposit', amountDisplay: 'USD 1,200.00', status: 'PENDING' })])
    expect(body.notes).toEqual([expect.objectContaining({ summary: 'Called her; sample on Friday' })])

    expect((await detail(b)).status).toBe(404)
    expect((await note(b, 'x')).status).toBe(404)
    expect((await note(viewer, 'x')).status).toBe(403)
    expect(((await (await detail(a)).json()) as { notes: unknown[] }).notes).toHaveLength(1)
  })

  it('stores category, level and tags, and groups and filters the directory by them', async () => {
    const res = await tag(a, { category: 'LED panels', level: 'A', tags: ['Canton Fair', 'Canton Fair'] })
    expect(res.status).toBe(200)
    const all = await list(a)
    expect(all.items.find((c) => c.id === contactId)).toMatchObject({ category: 'LED panels', level: 'A', tags: ['Canton Fair'] })
    expect(all.groups).toEqual({
      countries: [
        { value: 'AE', count: 1 },
        { value: 'DE', count: 1 },
      ],
      categories: [{ value: 'LED panels', count: 1 }],
      levels: [{ value: 'A', count: 1 }],
    })
    for (const query of ['?level=A', '?category=LED%20panels', '?tag=Canton%20Fair', '?country=DE']) {
      expect(
        (await list(a, query)).items.map((c) => c.id),
        query,
      ).toEqual([contactId])
    }
    expect((await list(a, '?level=B')).total).toBe(0)

    expect((await tag(b, { category: '', level: 'B', tags: [] })).status).toBe(404)
    expect((await tag(viewer, { category: '', level: 'B', tags: [] })).status).toBe(403)
    expect(await list(b)).toMatchObject({ total: 0, groups: { countries: [], categories: [], levels: [] } })
    expect((await list(a)).items.find((c) => c.id === contactId)).toMatchObject({ level: 'A' })
  })
})
