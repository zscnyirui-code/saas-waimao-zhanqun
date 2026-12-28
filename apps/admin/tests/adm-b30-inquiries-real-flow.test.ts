// @vitest-environment happy-dom
// Batch 30 walk, inquiries and customers: real handlers and migrations.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }), requireSession: async () => ({ ...ctx.session }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/customers' }))
vi.mock('next-intl/server', async (importOriginal) => ({ ...(await importOriginal<object>()), getLocale: async () => 'en' }))

import { GET as readTimeline } from '@/app/api/customers/[contactId]/timeline/route'
import { PATCH as patch, GET as readDetail } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { POST as undo } from '@/app/api/merchant/inquiries/[inquiryId]/spam/undo/route'
import { GET as inbox } from '@/app/api/merchant/inquiries/route'
import { CustomerTimeline } from '@/app/customers/customer-timeline'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import InquiryDetailPage from '@/app/inquiries/[inquiryId]/page'
import { reviseMerchantQuote } from '@/server/quote-list'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const uid = (n: number) => `30100000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER, OWNER, SALES, OUTSIDER, CONTACT] = [uid(1), uid(2), uid(3), uid(4), uid(5), uid(6)]
const [MINE, THEIRS, QUOTE] = [uid(10), uid(11), uid(12)]

describe('batch 30 inquiries and customers', () => {
  let tdb: TestDb
  const seed = async (run: (query: (sql: string, params?: unknown[]) => Promise<unknown>) => Promise<void>) =>
    tdb.admin.transaction(async (tx) => {
      // history is written directly; the lifecycle triggers are not what is under test
      for (const table of ['inquiry', 'quote']) await tx.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true), set_config('app.access_reason', 'seed a test', true)`)
      await run((sql, params) => tx.query(sql, params))
      await tx.query('RESET ROLE')
      for (const table of ['inquiry', 'quote']) await tx.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    })
  const timeline = async (userId: string, tenantId = TENANT) => {
    ctx.session = { tenantId, userId }
    const res = await readTimeline(new Request('http://admin.test/x'), { params: Promise.resolve({ contactId: CONTACT }) })
    return { status: res.status, body: (await res.json()) as { events?: { kind: string; reference: string | null; amountMinor: string | null }[] } }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await seed(async (q) => {
      await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@x.test', 'o'), ($2, 's@x.test', 's'), ($3, 'n@x.test', 'n')`, [
        OWNER,
        SALES,
        OUTSIDER,
      ])
      await q(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, 'b30-a', 'A Co', '甲', 'CN'), ($2, 'b30-b', 'B Co', '乙', 'CN')`,
        [TENANT, OTHER],
      )
      await q(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $3, 'OWNER', 'ACTIVE'), ($1, $4, 'SALES', 'ACTIVE'), ($2, $5, 'OWNER', 'ACTIVE')`,
        [TENANT, OTHER, OWNER, SALES, OUTSIDER],
      )
      await q(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Buyer', 'buyer@b.test')`, [CONTACT, TENANT])
      await q(
        `INSERT INTO inquiry (id, tenant_id, contact_id, channel, message, receipt_ref, assignee_id, received_at)
         VALUES ($1, $3, $4, 'WEB_FORM', 'hello', 'INQ-00000000000000A1', $5, '2026-12-01T00:00:00Z'), ($2, $3, $4, 'WEB_FORM', 'other', 'INQ-00000000000000B2', $6, '2026-12-02T00:00:00Z')`,
        [MINE, THEIRS, TENANT, CONTACT, SALES, OWNER],
      )
      await q(
        `INSERT INTO inbound_message (tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text, received_at)
         VALUES ($1, $2, 'p-1', 'buyer@b.test', 's', 'b', '2026-12-03T00:00:00Z')`,
        [TENANT, THEIRS],
      )
      await q(
        `INSERT INTO quote (id, tenant_id, kind, status, number_year, number_seq, inquiry_id, contact_id, currency, total_minor, approved_by, sent_at, valid_until, first_viewed_at, accepted_at)
         VALUES ($1, $2, 'QUOTE', 'ACCEPTED', 2026, 7, $3, $4, 'USD', 125000, $5, '2026-12-04T00:00:00Z', '2027-01-04T00:00:00Z', '2026-12-05T00:00:00Z', '2026-12-06T00:00:00Z')`,
        [QUOTE, TENANT, THEIRS, CONTACT, OWNER],
      )
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('1. shows the stored history newest first, within the member visibility', async () => {
    const owner = await timeline(OWNER)
    expect(owner.status).toBe(200)
    expect(owner.body.events?.map((e) => e.kind)).toEqual(['quoteAccepted', 'quoteViewed', 'quoteSent', 'replyReceived', 'inquiry', 'inquiry'])
    expect(owner.body.events?.[0]).toMatchObject({ reference: 'QT-2026-0007', amountMinor: '125000' })
    expect((await timeline(OUTSIDER, OTHER)).status).toBe(404)

    await seed(async (q) => q('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [TENANT]).then(() => {}))
    const sales = await timeline(SALES)
    expect(sales.body.events?.map((e) => e.reference)).toEqual(['INQ-00000000000000A1'])

    ctx.session = { tenantId: TENANT, userId: OWNER }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => readTimeline(new Request(`http://admin.test${url}`), { params: Promise.resolve({ contactId: CONTACT }) }))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(CustomerTimeline, { contactId: CONTACT, locale: 'en', empty: 'none' })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelectorAll('[data-customer-timeline] li')).toHaveLength(6)
    }, 10_000)
    expect(host.textContent).toContain('Quote accepted')
    expect(host.textContent).toContain('1,250.00')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const post = (path: string, body: unknown, method = 'POST') => {
    const req = new Request(`http://admin.test${path}`, { method, body: JSON.stringify(body) })
    Object.defineProperty(req, 'headers', { value: new Headers({ origin: 'http://admin.test', 'content-type': 'application/json' }) })
    return req
  }
  const stored = async (id: string) =>
    (
      (await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return tx.query('SELECT status, assignee_id FROM inquiry WHERE id = $1', [id])
      })) as { rows: { status: string; assignee_id: string | null }[] }
    ).rows[0]

  it('2. "Not spam" restores the earlier status and assigns nobody', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    for (const [n, status] of [
      [20, 'NEW'],
      [21, 'QUOTED'],
      [22, 'NEGOTIATING'],
    ] as const) {
      const id = uid(n)
      await seed(async (q) =>
        q(`INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email, status) VALUES ($1, $2, 'WEB_FORM', 'm', 'x@b.test', $3)`, [
          id,
          TENANT,
          status,
        ]).then(() => {}),
      )
      const marked = await patch(post(`/api/merchant/inquiries/${id}`, { status: 'SPAM' }, 'PATCH'), { params: Promise.resolve({ inquiryId: id }) })
      expect(marked.status, await marked.clone().text()).toBe(200)
      const undone = await undo(post(`/api/merchant/inquiries/${id}/spam/undo`, { restore: true }), { params: Promise.resolve({ inquiryId: id }) })
      expect(await undone.json()).toEqual({ restored: true, status })
      expect(await stored(id)).toEqual({ status, assignee_id: null })
    }

    const id = uid(21)
    await patch(post(`/api/merchant/inquiries/${id}`, { status: 'SPAM' }, 'PATCH'), { params: Promise.resolve({ inquiryId: id }) })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const params = { params: Promise.resolve({ inquiryId: id }) }
      if (url.endsWith('/spam/undo')) return undo(post(url, JSON.parse(String(init?.body))), params)
      if (url === `/api/merchant/inquiries/${id}`) return readDetail(new Request(`http://admin.test${url}`), params)
      return Response.json({ code: 'not_found' }, { status: 404 })
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: id, locale: 'en' })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-action="not-spam"]')).not.toBeNull()
    }, 10_000)
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="not-spam"]')?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-action="not-spam"]')).toBeNull()
    }, 10_000)
    expect(await stored(id)).toEqual({ status: 'QUOTED', assignee_id: null })
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('3. a template is added to the typed reply on the detail page, never over it', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === `/api/merchant/inquiries/${MINE}`) return readDetail(new Request(`http://admin.test${url}`), { params: Promise.resolve({ inquiryId: MINE }) })
      if (url === '/api/replies/templates') return Response.json({ items: [{ id: 't1', name: 'Price', language: 'en' }], nextCursor: null })
      if (url === '/api/replies/templates/t1') return Response.json({ subject: 'Template subject', body: '[price terms]' })
      return Response.json({ code: 'not_found' }, { status: 404 })
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: MINE, locale: 'en' })))
    const find = async <T extends Element>(selector: string) => {
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(host.querySelector(selector)).not.toBeNull()
      }, 10_000)
      return host.querySelector(selector) as T
    }
    const body = await find<HTMLTextAreaElement>('#m-reply-body')
    const type = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(body), 'value')?.set?.call(body, text)
        body.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await act(async () => (await find<HTMLButtonElement>('[data-template-picker-action="open"]')).click())
    const insert = async () => act(async () => (await find<HTMLButtonElement>('[data-template-picker-action="insert"]')).click())

    await type('Hello Ana.')
    await insert()
    await vi.waitFor(() => expect(body.value).toBe('Hello Ana.\n\n[price terms]'))

    await type('AB')
    await act(async () => {
      body.focus()
      body.setSelectionRange(1, 1)
      body.blur()
    })
    await insert()
    await vi.waitFor(() => expect(body.value).toBe('A\n\n[price terms]\n\nB'))
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('4. an Arabic inquiry opens with Arabic as the buyer language, and Chinese is listed', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    const id = uid(40)
    await seed(async (q) =>
      q(`INSERT INTO inquiry (id, tenant_id, channel, message, status) VALUES ($1, $2, 'WEB_FORM', $3, 'NEW')`, [id, TENANT, 'مرحبا، نحتاج إلى عرض سعر']).then(
        () => {},
      ),
    )
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => readDetail(new Request(`http://admin.test${url}`), { params: Promise.resolve({ inquiryId: id }) }))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: id, locale: 'en' })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector<HTMLSelectElement>('#m-reply-lang')?.value).toBe('ar')
    }, 10_000)
    expect([...host.querySelectorAll('#m-reply-lang option')].map((o) => o.getAttribute('value'))).toEqual(['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'ar'])
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('5. "Mark lost" closes the inquiry and keeps the reason as an internal note', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    const id = uid(50)
    await seed(async (q) =>
      q(`INSERT INTO inquiry (id, tenant_id, channel, message, status) VALUES ($1, $2, 'WEB_FORM', 'm', 'QUOTED')`, [id, TENANT]).then(() => {}),
    )
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return Response.json({ code: 'not_found' }, { status: 404 })
      return patch(post(url, JSON.parse(String(init.body)), 'PATCH'), { params: Promise.resolve({ inquiryId: id }) })
    })
    const row = {
      id,
      status: 'quoted',
      mine: true,
      buyerName: 'B',
      company: 'C',
      country: 'NO',
      summary: 'm',
      receivedLabel: 'x',
      channel: 'FORM',
      email: 'b@b.test',
      phone: '—',
      source: 'FORM',
      history: '—',
      owner: '—',
    } as const
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () =>
      root.render(createElement(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/x', escalationLabel: 'x', items: [row], liveEnabled: true })),
    )
    await act(async () => document.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')?.click())
    const reason = document.querySelector<HTMLInputElement>('[data-inquiry-lost-reason]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reason), 'value')?.set?.call(reason, 'Chose another supplier')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => document.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="status-lost"]')?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector('[data-inquiry-current-status]')?.textContent).toContain('Lost')
    }, 10_000)
    expect((await stored(id))?.status).toBe('LOST')
    const notes = (await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query(`SELECT payload->>'body' AS body FROM inquiry_event WHERE inquiry_id = $1 AND type = 'NOTE'`, [id])
    })) as { rows: { body: string }[] }
    expect(notes.rows).toEqual([{ body: 'Chose another supplier' }])
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('6. search finds an inquiry by its tags and by the reply thread, within the member visibility', async () => {
    await seed(async (q) => {
      await q(`UPDATE inquiry SET tags = ARRAY['vip-distributor'] WHERE id = $1`, [MINE])
      await q(`UPDATE inquiry SET tags = ARRAY['other-tag'] WHERE id = $1`, [THEIRS])
    })
    const search = async (userId: string, term: string) => {
      ctx.session = { tenantId: TENANT, userId }
      const res = await inbox(new Request(`http://admin.test/api/merchant/inquiries?q=${encodeURIComponent(term)}`))
      const body = (await res.json()) as { items: { id: string }[] }
      expect(res.status, JSON.stringify(body)).toBe(200)
      return body.items.map((r) => r.id)
    }
    expect(await search(OWNER, 'vip-distrib')).toEqual([MINE])
    expect(await search(SALES, 'other-tag')).toEqual([])
    // a mail the buyer sent afterwards, seeded on the other member's inquiry
    await seed(async (q) => {
      await q(`UPDATE inbound_message SET body_text = 'please ship by sea freight' WHERE tenant_id = $1 AND provider_email_id = 'p-1'`, [TENANT])
    })
    expect(await search(OWNER, 'sea freight')).toEqual([THEIRS])
    expect(await search(SALES, 'sea freight')).toEqual([])
  }, 60_000)

  const mountDetail = async (id: string, props: Record<string, unknown> = {}) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const params = { params: Promise.resolve({ inquiryId: id }) }
      if (url !== `/api/merchant/inquiries/${id}`) return Response.json({ code: 'not_found' }, { status: 404 })
      if (init?.method === 'PATCH') return patch(post(url, JSON.parse(String(init.body)), 'PATCH'), params)
      return readDetail(new Request(`http://admin.test${url}`), params)
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: id, locale: 'en', ...props })))
    const find = async <T extends Element>(selector: string) => {
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(host.querySelector(selector)).not.toBeNull()
      }, 10_000)
      return host.querySelector(selector) as T
    }
    const close = async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
    return { host, find, close }
  }

  it('7. the detail page marks an inquiry lost, with the reason', async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    const id = uid(70)
    await seed(async (q) =>
      q(`INSERT INTO inquiry (id, tenant_id, channel, message, status) VALUES ($1, $2, 'WEB_FORM', 'm', 'IN_PROGRESS')`, [id, TENANT]).then(() => {}),
    )
    const page = await mountDetail(id)
    const reason = await page.find<HTMLInputElement>('[data-inquiry-lost-reason]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reason), 'value')?.set?.call(reason, 'No budget')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => (await page.find<HTMLButtonElement>('[data-action="mark-lost"]')).click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(page.host.querySelector('[data-action="mark-lost"]')).toBeNull()
    }, 10_000)
    expect((await stored(id))?.status).toBe('LOST')
    const notes = (await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query(`SELECT payload->>'body' AS body FROM inquiry_event WHERE inquiry_id = $1 AND type = 'NOTE'`, [id])
    })) as { rows: { body: string }[] }
    expect(notes.rows).toEqual([{ body: 'No budget' }])
    await page.close()
  }, 60_000)

  it('8. a sales member is offered the customer handoff, not "Assign to a colleague"', async () => {
    const propsOf = async (userId: string) => {
      ctx.session = { tenantId: TENANT, userId }
      const tree = await InquiryDetailPage({ params: Promise.resolve({ inquiryId: MINE }) })
      const seen: Record<string, unknown>[] = []
      const walk = (node: unknown) => {
        if (Array.isArray(node)) return node.forEach(walk)
        if (!node || typeof node !== 'object') return
        const element = node as { type?: unknown; props?: Record<string, unknown> }
        if (element.type === MobileInquiryDetail && element.props) seen.push(element.props)
        walk(element.props?.children)
      }
      walk(tree)
      return seen[0]
    }
    expect((await propsOf(SALES))?.mayAssign).toBe(false)
    expect((await propsOf(OWNER))?.mayAssign).toBe(true)

    ctx.session = { tenantId: TENANT, userId: SALES }
    const page = await mountDetail(MINE, { mayAssign: false })
    await act(async () => (await page.find<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')).click())
    const link = await page.find<HTMLAnchorElement>('[data-customer-handoff]')
    expect(link.getAttribute('href')).toBe('/customers/directory')
    expect(page.host.querySelector('[data-action="show-colleagues"]')).toBeNull()
    await page.close()
  }, 60_000)

  it('9. revising a quote keeps a valid-until date that is still ahead', async () => {
    const ahead = new Date(Date.now() + 4 * 86_400_000).toISOString()
    for (const [n, validUntil, kept] of [
      [90, ahead, ahead],
      [91, '2026-01-01T00:00:00.000Z', null],
    ] as const) {
      await seed(async (q) =>
        q(
          `INSERT INTO quote (id, tenant_id, kind, status, number_year, number_seq, contact_id, currency, total_minor, approved_by, sent_at, valid_until)
           VALUES ($1, $2, 'QUOTE', 'SENT', 2026, $3, $4, 'USD', 100, $5, '2025-12-01T00:00:00Z', $6)`,
          [uid(n), TENANT, n, CONTACT, OWNER, validUntil],
        ).then(() => {}),
      )
      const draft = await reviseMerchantQuote(createEntryDb(tdb.appDriver, 'admin'), { tenantId: TENANT, userId: OWNER }, uid(n))
      const row = (await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return tx.query('SELECT valid_until FROM quote WHERE id = $1', [draft.id])
      })) as { rows: { valid_until: Date | null }[] }
      expect(row.rows[0]?.valid_until ? new Date(row.rows[0].valid_until).toISOString() : null).toBe(kept)
    }
  }, 60_000)

})
