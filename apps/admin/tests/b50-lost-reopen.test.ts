// @vitest-environment happy-dom
// Lost is not a dead end: a lost inquiry can be reopened to where it was, and the result of marking it lost names quotes
// the buyer can still open.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PATCH as patchRoute, GET as readDetail } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { parsePatchMerchantInquiryInput, patchMerchantInquiry } from '@/server/merchant-inquiry-patch-events'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }), requireSession: async () => ({ ...ctx.session }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/inquiries' }))

import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('reopening a lost inquiry', () => {
  let tdb: TestDb
  let who: { tenantId: string; userId: string }
  let viewer: { tenantId: string; userId: string }

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      if (who) await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  beforeAll(async () => {
    tdb = await createTestDb()
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('harbor', 'Harbor Lighting Co., Ltd.', '港湾照明', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const member = async (email: string, role: string) => {
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
      return { tenantId, userId }
    }
    const owner = await member('owner@harbor.test', 'OWNER')
    viewer = await member('viewer@harbor.test', 'VIEWER')
    who = owner
    ctx.session = owner
    ctx.getDb.mockResolvedValue(db())
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
  }, 60_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  }, 60_000)

  const inquiry = async (status: string) => {
    const id = await one(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ($1, 'WEB_FORM', 'buyer@example.test', 'Price for panel lights') RETURNING id`,
      [who.tenantId],
    )
    if (status !== 'NEW') await sql('UPDATE inquiry SET status = $2 WHERE id = $1', [id, status])
    return id
  }
  const patch = (id: string, body: unknown, as = who) => {
    const input = parsePatchMerchantInquiryInput(body)
    if (!input) throw new Error('rejected body')
    return patchMerchantInquiry(db(), as, id, input)
  }
  const status = async (id: string) => (await sql<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [id]))[0]?.status

  it.each([
    ['NEW', 'IN_PROGRESS'],
    ['IN_PROGRESS', 'IN_PROGRESS'],
    ['QUOTED', 'QUOTED'],
    ['NEGOTIATING', 'NEGOTIATING'],
  ])('lost from %s reopens as %s, with one history entry and one audit row', async (before, after) => {
    const id = await inquiry(before)
    await patch(id, { status: 'LOST' })
    const out = await patch(id, { reopen: true })
    expect(out.inquiry.status).toBe(after)
    expect(await status(id)).toBe(after)
    const events = await sql<{ payload: { from: string; to: string } }>(
      "SELECT payload FROM inquiry_event WHERE inquiry_id = $1 AND type = 'STATUS_CHANGE' AND payload->>'from' = 'LOST'",
      [id],
    )
    expect(events.map((e) => e.payload)).toEqual([{ from: 'LOST', to: after, reopened: true }])
    const audit = await sql<{ actor_id: string }>(
      "SELECT actor_id FROM audit_log WHERE target_id = $1 AND action = 'inquiry.status_changed' AND metadata->>'from' = 'LOST'",
      [id],
    )
    expect(audit.map((a) => a.actor_id)).toEqual([who.userId])
  })

  it('needs the right that marking needs, only reopens a lost one, and takes no status with it', async () => {
    const id = await inquiry('IN_PROGRESS')
    await expect(patch(id, { reopen: true })).rejects.toMatchObject({ code: 'conflict' })
    await patch(id, { status: 'LOST' })
    await expect(patch(id, { reopen: true }, viewer)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await status(id)).toBe('LOST')
    expect(parsePatchMerchantInquiryInput({ reopen: true, status: 'WON' })).toBeNull()
  })

  it('names the sent quote the buyer can still open, and leaves it as it is', async () => {
    const id = await inquiry('QUOTED')
    const quote = await one(`INSERT INTO quote (tenant_id, kind, currency, inquiry_id) VALUES ($1, 'QUOTE', 'USD', $2) RETURNING id`, [who.tenantId, id])
    await tdb.admin.transaction(async (tx) => {
      // only a signed-in member with the send right sends a quote
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel light', 1, 1000, 'MANUAL')`,
        [who.tenantId, quote],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days', public_token_hash = sha256('t'::bytea) WHERE id = $1`,
        [quote, who.userId],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"x"}')`, [who.tenantId, quote])
    })
    const out = await patch(id, { status: 'LOST' })
    expect(out.openQuotes).toEqual([{ id: quote, number: expect.stringMatching(/^QT-/) }])
    expect((await sql<{ status: string }>('SELECT status FROM quote WHERE id = $1', [quote]))[0]?.status).toBe('SENT')
    expect((await patch(await inquiry('NEW'), { status: 'LOST' })).openQuotes).toEqual([])
  })

  /** A sent quote of this inquiry, issued by the owner */
  const sentQuote = async (inquiryId: string) => {
    const quote = await one(`INSERT INTO quote (tenant_id, kind, currency, inquiry_id) VALUES ($1, 'QUOTE', 'USD', $2) RETURNING id`, [who.tenantId, inquiryId])
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Light', 1, 1000, 'MANUAL')`,
        [who.tenantId, quote],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days', public_token_hash = sha256(convert_to($3, 'UTF8')) WHERE id = $1`,
        [quote, who.userId, quote],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"x"}')`, [who.tenantId, quote])
    })
    return quote
  }

  it('a quote accepted while the inquiry was lost reopens it as won', async () => {
    for (const before of ['QUOTED', 'IN_PROGRESS']) {
      const id = await inquiry(before)
      const quote = await sentQuote(id)
      await patch(id, { status: 'LOST' })
      // only the buyer moves a quote to accepted; their side is not under test
      await tdb.admin.transaction(async (tx) => {
        await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), first_viewed_at = now() WHERE id = $1`, [quote])
        await tx.query('RESET ROLE')
        await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
      })
      expect((await patch(id, { reopen: true })).inquiry.status).toBe('WON')
    }
  })

  it('a withdrawn quote is not named as open', async () => {
    const id = await inquiry('QUOTED')
    const quote = await sentQuote(id)
    await sql('UPDATE quote SET public_token_hash = NULL WHERE id = $1', [quote])
    expect((await patch(id, { status: 'LOST' })).openQuotes).toEqual([])
  })

  it('reopening an inquiry of a removed member gives it to the person reopening, and leaves a member’s with them', async () => {
    const gone = await one("INSERT INTO user_account (email, display_name) VALUES ('gone@harbor.test', 'gone') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, 'SALES', 'SUSPENDED', now())", [who.tenantId, gone])
    for (const [assignee, expected] of [
      [gone, who.userId],
      [viewer.userId, viewer.userId],
    ]) {
      const id = await inquiry('IN_PROGRESS')
      await sql('UPDATE inquiry SET assignee_id = $2 WHERE id = $1', [id, assignee])
      await patch(id, { status: 'LOST' })
      expect((await patch(id, { reopen: true })).inquiry.assigneeId).toBe(expected)
      expect((await sql<{ assignee_id: string }>('SELECT assignee_id FROM inquiry WHERE id = $1', [id]))[0]?.assignee_id).toBe(expected)
      const events = await sql<{ payload: { assigneeId: string } }>("SELECT payload FROM inquiry_event WHERE inquiry_id = $1 AND type = 'ASSIGN'", [id])
      expect(events.map((e) => e.payload.assigneeId)).toEqual(assignee === gone ? [who.userId] : [])
    }
  })

  const openQuote = [{ id: '30100000-0000-4000-8000-000000000001', number: 'QT-2026-0001' }]
  const serve = (id: string) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const params = { params: Promise.resolve({ inquiryId: id }) }
      if (url !== `/api/merchant/inquiries/${id}`) return Response.json({ code: 'not_found' }, { status: 404 })
      const req = new Request(`http://admin.test${url}`, init?.method === 'PATCH' ? { method: 'PATCH', body: String(init.body) } : {})
      if (init?.method !== 'PATCH') return readDetail(req, params)
      Object.defineProperty(req, 'headers', { value: new Headers({ origin: 'http://admin.test', 'content-type': 'application/json' }) })
      const res = await patchRoute(req, params)
      const body = (await res.json()) as object
      // the sent quote itself is covered above; here only that the result names it
      return Response.json('openQuotes' in body && String(init.body).includes('LOST') ? { ...body, openQuotes: openQuote } : body, { status: res.status })
    })
  }
  const click = async (selector: string) => {
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector(selector)).not.toBeNull()
    }, 10_000)
    await act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())
  }
  const shows = (selector: string) =>
    vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector(selector)).not.toBeNull()
    }, 10_000)
  const mount = async (element: Parameters<ReturnType<typeof createRoot>['render']>[0]) => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(element))
    return async () => {
      await act(async () => root.unmount())
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
    }
  }

  it('phone: the result names the open quote and offers Reopen, which brings the status back', async () => {
    const id = await inquiry('QUOTED')
    serve(id)
    const close = await mount(createElement(MobileInquiryDetail, { inquiryId: id, locale: 'en' }))
    await click('[data-action="mark-lost"]')
    await shows('[data-open-quote] a[href="/quotes/editor/30100000-0000-4000-8000-000000000001"]')
    await click('[data-action="reopen"]')
    await shows('[data-action="mark-lost"]')
    expect(document.querySelector('[data-open-quote]')).toBeNull()
    expect(await status(id)).toBe('QUOTED')
    await close()
  }, 60_000)

  it('desktop: the same, also on an inquiry that was already lost', async () => {
    const id = await inquiry('QUOTED')
    serve(id)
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
    const list = (item: object) =>
      createElement(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/x', escalationLabel: 'x', items: [item as typeof row], liveEnabled: true })
    let close = await mount(list(row))
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-followup-action="status-lost"]')
    await shows('[data-open-quote]')
    await shows('[data-inquiry-followup-action="reopen"]')
    await close()

    // later: the list as it loads for a lost inquiry
    serve(id)
    close = await mount(list({ ...row, status: 'processing', lost: true }))
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-followup-action="reopen"]')
    await shows('[data-inquiry-followup-action="status-lost"]')
    expect(await status(id)).toBe('QUOTED')
    await close()
  }, 60_000)
})
