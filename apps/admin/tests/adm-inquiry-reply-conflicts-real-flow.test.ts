// @vitest-environment happy-dom
// D2-09 / D3: two members (or two presses) work on the same reply, or the member opens another inquiry while a save is slow.
// The buyer gets one answer, nobody's newer text is lost without a word, and one inquiry's result never lands on another.
// Real pages, route handlers and database; only the mail provider's HTTP endpoint is a stub.
import { randomUUID } from 'node:crypto'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Locale = 'en' | 'zh-CN'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as sendReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const SAVED = 'Saved text: we can ship 500 lamps.'
const EDITED = 'Edited text: we can ship 800 lamps.'
const COLLEAGUE = 'Colleague text: we can ship 100 lamps.'
const FOLLOW_UP = 'Follow-up text: the lamps left our factory.'
const PENDING = [{ key: 'unit_price', kind: 'PRICE', label: 'Unit price' }]

const ALREADY_ANSWERED: Record<Locale, RegExp> = {
  en: /\balready\b.{0,20}\b(answer|repl|sent)/i,
  'zh-CN': /已经?[^。，]{0,8}(回复|答复|发出|发送)/,
}
const TEXT_CHANGED: Record<Locale, RegExp> = {
  en: /\b(changed|updated|newer)\b/i,
  'zh-CN': /(已|被|有)[^。，]{0,8}(修改|更改|改动|更新|改过|变化|变动)/,
}

type Surface = 'studio' | 'desktop' | 'mobile'
const SURFACES: readonly Surface[] = ['studio', 'desktop', 'mobile']
const LOCALES: readonly Locale[] = ['en', 'zh-CN']
const EVERYWHERE = SURFACES.flatMap((surface) => LOCALES.map((locale) => [surface, locale] as const))
const ON: Record<Surface, Record<'subject' | 'body' | 'send' | 'save' | 'pending' | 'confirm' | 'receipt', string>> = {
  studio: {
    subject: '[data-draft-subject="true"]',
    body: 'textarea[data-draft-body="true"]',
    send: '[data-studio-action="approve-send"]',
    save: '[data-studio-action="save-draft"]',
    pending: '[data-pending-commitments="true"]',
    confirm: '[data-studio-action="confirm-pending-commitments"]',
    receipt: '[data-inq-state-card="sent_receipt"]',
  },
  desktop: {
    subject: '[data-inquiry-draft-field="subject"]',
    body: 'textarea[data-inquiry-draft-field="body"]',
    send: '[data-inquiry-studio-action="approve-send"]',
    save: '[data-inquiry-studio-action="save-draft"]',
    pending: '[data-inquiry-studio-action="clear-pending-fields"]',
    confirm: '[data-inquiry-studio-action="clear-pending-fields"]',
    receipt: '[data-inquiry-delivery-receipt]',
  },
  mobile: {
    subject: 'input[name="subject"]',
    body: 'textarea[name="body"]',
    send: '[data-action="send-reply"]',
    save: '[data-action="save-draft"]',
    pending: '[data-action="clear-pending-fields"]',
    confirm: '[data-action="clear-pending-fields"]',
    receipt: '[data-send-receipt="true"]',
  },
}

interface Inquiry {
  readonly id: string
  readonly draftId: string
  readonly buyer: string
  readonly email: string
  readonly body: string
}

describe('two people, or two inquiries, around one reply', () => {
  let tdb: TestDb
  let owner: Session
  let colleague: Session
  let root: Root | null = null
  let serial = 0

  // the network between the page and the server, and the mail provider behind it
  const provider = { status: 200, accepted: [] as { to: string; text: string }[] }
  const net = { busy: 0, hold: null as { action: string; until: Promise<void> } | null, fail: '', loseAnswerOf: '' }

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(email: string, role: string, tenantId: string): Promise<Session> {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' }
  }

  const api = (path: string, method: string, body: string) => {
    const [, , , , inquiryId = '', action = ''] = path.split('/')
    const request = {
      url: `${ORIGIN}${path}`,
      method,
      headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
      body: new Response(body).body,
    } as unknown as Request
    const context = { params: Promise.resolve({ inquiryId }) }
    if (action === 'reply-draft') return saveDraft(request, context)
    if (action === 'reply-send') return sendReply(request, context)
    if (action === '') return readInquiry(request, context)
    return Response.json({}, { status: 404 })
  }

  /** The colleague works in a browser of their own; their requests carry no version, as the API allows. */
  async function asColleague(path: string, method: string, body: unknown) {
    ctx.session = colleague
    const res = await api(path, method, JSON.stringify(body))
    ctx.session = owner
    expect(res.status).toBe(200)
    return (await res.json()) as { draft: { id: string }; outboundMessage?: { status: string } }
  }
  const colleagueSaves = (inq: Inquiry, body: string, subject = 'Re: lamps') =>
    asColleague(`/api/merchant/inquiries/${inq.id}/reply-draft`, 'PUT', { language: 'en', tone: 'DETAILED', subject, body, pendingFields: [] })
  const colleagueSends = (inq: Inquiry) =>
    asColleague(`/api/merchant/inquiries/${inq.id}/reply-send`, 'POST', { draftId: inq.draftId, idempotencyKey: `colleague-${randomUUID()}` })

  /** An inquiry of the owner; with a saved reply unless `body` is null. */
  async function inquiry(body: string | null = SAVED, pendingFields: readonly unknown[] = []): Promise<Inquiry> {
    serial += 1
    const id = randomUUID()
    const buyer = `Buyer${serial}x`
    const email = `buyer${serial}@lumen-trade.example`
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, assignee_id)
       VALUES ($1, $2, 'MANUAL', $3, $3, $4, 'Need lamps', $5)`,
      [id, owner.tenantId, buyer, email, owner.userId],
    )
    if (body === null) return { id, draftId: '', buyer, email, body: '' }
    const res = await api(
      `/api/merchant/inquiries/${id}/reply-draft`,
      'PUT',
      JSON.stringify({ language: 'en', tone: 'DETAILED', subject: 'Re: lamps', body, pendingFields }),
    )
    expect(res.status).toBe(200)
    return { id, draftId: ((await res.json()) as { draft: { id: string } }).draft.id, buyer, email, body }
  }

  /** What the buyer received, checked against what the workspace has on record. */
  async function mailed(inq: Inquiry) {
    const received = provider.accepted.filter((mail) => mail.to === inq.email).map((mail) => mail.text)
    const rows = await sql<{ body_text: string }>(`SELECT body_text FROM outbound_message WHERE inquiry_id = $1 AND status = 'SENT' ORDER BY created_at`, [
      inq.id,
    ])
    expect(rows.map((row) => row.body_text)).toEqual(received)
    return received
  }
  const drafts = (inq: Inquiry, status: string) =>
    sql<{ id: string; body: string; pending: number }>(
      `SELECT id, body, jsonb_array_length(pending_fields) AS pending FROM reply_draft WHERE inquiry_id = $1 AND status = $2 ORDER BY created_at`,
      [inq.id, status],
    )
  const bodies = async (inq: Inquiry, status: string) => (await drafts(inq, status)).map((row) => row.body)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('conflict-a', 'A', 'A', 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    owner = await member('owner@conflict-a.test', 'OWNER', tenant?.id ?? '')
    colleague = await member('colleague@conflict-a.test', 'ADMIN', tenant?.id ?? '')
    ctx.session = owner

    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://api.resend.com/emails') {
        if (provider.status !== 200) return Response.json({ message: 'refused' }, { status: provider.status })
        const mail = JSON.parse(String(init?.body)) as { to: string[]; text: string }
        provider.accepted.push({ to: mail.to[0] ?? '', text: mail.text })
        return Response.json({ id: `msg_${provider.accepted.length}` })
      }
      const action = url.split('/')[5] ?? ''
      if (net.hold?.action === action) await net.hold.until
      net.busy += 1
      try {
        if (net.fail && net.fail === action) return Response.json({ code: 'internal' }, { status: 500 })
        const res = await api(url, init?.method ?? 'GET', String(init?.body ?? ''))
        if (net.loseAnswerOf && net.loseAnswerOf === action) throw new TypeError('network')
        return res
      } finally {
        net.busy -= 1
      }
    })
  }, 120_000)

  async function close() {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
  }

  afterEach(async () => {
    Object.assign(net, { hold: null, fail: '', loseAnswerOf: '' })
    provider.status = 200
    ctx.locale = 'en'
    ctx.session = owner
    await quiet()
    await close()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)
  const el = <T extends HTMLElement>(selector: string) => {
    const found = find<T>(selector)
    if (!found) throw new Error(`not on the page: ${selector}`)
    return found
  }
  const click = (selector: string) => act(async () => el(selector).click())
  const textIn = (surface: Surface) => el<HTMLTextAreaElement>(ON[surface].body).value
  const texts = (selector: string) => [...document.querySelectorAll(selector)].map((node) => node.textContent ?? '')
  const alerts = () => texts('[role="alert"], [data-studio-feedback="error"]').join('\n')
  const notices = () => texts('[role="alert"], [role="status"]')

  /** Waits until no request that is not held back is running any more. */
  async function quiet() {
    for (let calm = 0; calm < 4; ) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15))
      })
      calm = net.busy === 0 ? calm + 1 : 0
    }
  }
  async function press(selector: string) {
    await click(selector)
    await quiet()
  }

  async function fill(selector: string, text: string) {
    await act(async () => {
      const field = el<HTMLInputElement | HTMLTextAreaElement>(selector)
      const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(el<HTMLInputElement>(selector).value).toBe(text)
  }
  const type = (surface: Surface, text: string) => fill(ON[surface].body, text)

  /** The studio shows a preview until "edit" is pressed; the button is off while a request of the page is running. */
  async function openEditor(surface: Surface) {
    if (surface !== 'studio' || find(ON.studio.body)) return
    await click('[data-studio-action="edit-draft"]')
  }

  /** Goes to an inquiry inside the page that is already open, as a member would. */
  async function show(surface: Surface, inq: Inquiry) {
    const row = (selector: string) => {
      const found = [...document.querySelectorAll<HTMLElement>(selector)].find((node) => node.textContent?.includes(inq.buyer))
      if (!found) throw new Error(`no row for ${inq.buyer}`)
      return found
    }
    if (surface === 'studio') await act(async () => row('[data-inquiry-select]').click())
    if (surface === 'desktop') {
      if (find(ON.desktop.body)) {
        await act(async () => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        await vi.waitFor(() => expect(find(ON.desktop.body)).toBeNull())
      }
      await act(async () => row('li button').click())
      await click('[data-action="open-inquiry-studio"]')
    }
    // each inquiry has its own address on the phone, and the page remounts the component for every load
    if (surface === 'mobile') {
      await act(async () => root?.render(h(MobileInquiryDetail, { key: randomUUID(), inquiryId: inq.id, locale: ctx.locale as Locale })))
    }
    await quiet()
    await openEditor(surface)
  }

  /** Loads the page anew and opens the first inquiry. */
  async function open(surface: Surface, inqs: readonly [Inquiry, ...Inquiry[]], locale: Locale = 'en') {
    if (root) await close()
    ctx.locale = locale
    root = createRoot(document.body.appendChild(document.createElement('div')))
    if (surface === 'studio') {
      const page = await InquiryStudioPage()
      await act(async () => root?.render(page))
    }
    if (surface === 'desktop') {
      const items = inqs.map((inq) => ({
        id: inq.id,
        buyerName: inq.buyer,
        company: inq.buyer,
        country: 'SE',
        summary: 'Need lamps',
        status: 'processing' as const,
        mine: true,
        receivedLabel: '2026-12-20 09:30',
        channel: 'MANUAL',
        email: inq.email,
        phone: '',
        source: 'MANUAL',
        history: '',
        owner: '',
      }))
      await act(async () =>
        root?.render(h(SalesInquiriesDesktop, { locale, escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items, liveEnabled: true })),
      )
    }
    await show(surface, inqs[0])
  }

  async function openSaved(surface: Surface, inq: Inquiry, locale: Locale = 'en') {
    await open(surface, [inq], locale)
    expect(textIn(surface)).toBe(inq.body)
  }

  describe('the inquiry was answered while my reply was open', () => {
    it.each(EVERYWHERE)('%s, %s: a colleague sent; my edited text is refused with the reason and stays on screen', async (surface, locale) => {
      const inq = await inquiry()
      await openSaved(surface, inq, locale)
      await colleagueSends(inq)

      await type(surface, EDITED)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([SAVED])
      expect(alerts()).toMatch(ALREADY_ANSWERED[locale])
      expect(textIn(surface)).toBe(EDITED)

      // an impatient second press does not get it through either
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([SAVED])
      expect(await bodies(inq, 'SENT')).toEqual([SAVED])
      expect(textIn(surface)).toBe(EDITED)
    })

    it.each(SURFACES)('%s: my own first press went through but its answer was lost', async (surface) => {
      const inq = await inquiry()
      await openSaved(surface, inq)
      net.loseAnswerOf = 'reply-send'
      await press(ON[surface].send)
      net.loseAnswerOf = ''
      expect(await mailed(inq)).toEqual([SAVED])
      expect(find(ON[surface].receipt)).toBeNull()

      await openEditor(surface)
      await type(surface, EDITED)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([SAVED])
      expect(await bodies(inq, 'SENT')).toEqual([SAVED])
      expect(alerts()).toMatch(ALREADY_ANSWERED.en)
      expect(textIn(surface)).toBe(EDITED)
    })

    it.each(SURFACES)('%s: a follow-up written after the page showed my reply as sent goes out', async (surface) => {
      const inq = await inquiry()
      await openSaved(surface, inq)
      await press(ON[surface].send)
      expect(find(ON[surface].receipt)).not.toBeNull()

      await openEditor(surface)
      await type(surface, FOLLOW_UP)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([SAVED, FOLLOW_UP])
      expect(await bodies(inq, 'SENT')).toEqual([SAVED, FOLLOW_UP])
    })

    it.each(SURFACES)("%s: a follow-up written on a page loaded after the colleague's reply goes out", async (surface) => {
      const inq = await inquiry()
      await colleagueSends(inq)
      await openSaved(surface, inq)
      await type(surface, FOLLOW_UP)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([SAVED, FOLLOW_UP])
    })

    it.each(SURFACES.flatMap((surface) => [[surface, 'my'] as const, [surface, "the colleague's"] as const]))(
      '%s: after %s reply was recorded as FAILED, the edited text goes out once',
      async (surface, whose) => {
        const inq = await inquiry()
        await openSaved(surface, inq)
        provider.status = 422
        if (whose === 'my') await press(ON[surface].send)
        else expect((await colleagueSends(inq)).outboundMessage?.status).toBe('FAILED')
        provider.status = 200
        expect(await mailed(inq)).toEqual([])

        await openEditor(surface)
        await type(surface, EDITED)
        await press(ON[surface].send)
        expect(await mailed(inq)).toEqual([EDITED])
        expect(await sql('SELECT status, body_text FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at', [inq.id])).toEqual([
          { status: 'FAILED', body_text: SAVED },
          { status: 'SENT', body_text: EDITED },
        ])
      },
    )
  })

  describe('another inquiry was opened while the first one was still being saved', () => {
    const Y_TEXT = 'Y text: the price will be confirmed later.'
    const Y_TYPED = 'Y text: the price will be confirmed by Friday.'
    const Y_FINAL = 'Y text: the price is USD 9 per lamp.'
    const CASES = [
      ['send', 'reply-draft', 'goes through'],
      ['send', 'reply-draft', 'fails'],
      ['send', 'reply-send', 'goes through'],
      ['save', 'reply-draft', 'goes through'],
      ['save', 'reply-draft', 'fails'],
    ] as const

    it.each(SURFACES.flatMap((surface) => CASES.map((rest) => [surface, ...rest] as const)))(
      '%s: pressed %s on X, slow %s that %s: Y keeps its draft, its price warning and its blocked send',
      async (surface, pressed, slow, outcome) => {
        const x = await inquiry()
        const y = await inquiry(Y_TEXT, PENDING)
        await open(surface, [x, y])
        await type(surface, EDITED)

        let release = () => {}
        net.hold = {
          action: slow,
          until: new Promise((resolve) => {
            release = resolve
          }),
        }
        if (outcome === 'fails') net.fail = slow
        await press(ON[surface][pressed])

        // the studio may keep its editor closed until X is done; Y's stored text is on screen either way
        const editorLocked = () => surface === 'studio' && el<HTMLButtonElement>('[data-studio-action="edit-draft"]').disabled
        await show(surface, y)
        const typedEarly = find(ON[surface].body) !== null
        if (typedEarly) {
          expect(textIn(surface)).toBe(Y_TEXT)
          await type(surface, Y_TYPED)
        } else {
          expect(editorLocked()).toBe(true)
          expect(document.body.textContent).toContain(Y_TEXT)
        }
        expect(find(ON[surface].pending)).not.toBeNull()
        const before = notices()

        release()
        net.hold = null
        await quiet()
        net.fail = ''

        expect(notices()).toEqual(before)
        expect(find(ON[surface].receipt)).toBeNull()
        expect(find(ON[surface].pending)).not.toBeNull()
        if (typedEarly) expect(textIn(surface)).toBe(Y_TYPED)
        else await openEditor(surface)
        expect(textIn(surface)).toBe(typedEarly ? Y_TYPED : Y_TEXT)
        // the studio never greys this button out for an open price; the server refuses instead
        if (surface !== 'studio') expect(el<HTMLButtonElement>(ON[surface].send).disabled).toBe(true)
        expect(await mailed(y)).toEqual([])
        const [draft, ...others] = await drafts(y, 'DRAFT')
        expect(others).toEqual([])
        expect(draft).toMatchObject({ id: y.draftId, pending: 1 })
        expect([Y_TEXT, Y_TYPED]).toContain(draft?.body)

        // X got its own text or nothing, never Y's
        const xMails = await mailed(x)
        expect(xMails).toEqual(pressed === 'send' && outcome === 'goes through' ? [EDITED] : [])
        const [xDraft] = await drafts(x, xMails.length ? 'SENT' : 'DRAFT')
        expect(xDraft).toMatchObject({ id: x.draftId, body: outcome === 'fails' ? SAVED : EDITED })

        // Y is still whole: once its price is settled, its own draft is the one that goes out
        await openEditor(surface)
        await type(surface, Y_FINAL)
        await press(ON[surface].confirm)
        await press(ON[surface].send)
        expect(await mailed(y)).toEqual([Y_FINAL])
        expect(await drafts(y, 'SENT')).toEqual([{ id: y.draftId, body: Y_FINAL, pending: 0 }])
      },
    )
  })

  describe('a colleague saved other text while my reply was open', () => {
    it.each(EVERYWHERE)('%s, %s: pressing send without editing mails nothing; after a reload the new text goes out', async (surface, locale) => {
      const inq = await inquiry()
      await openSaved(surface, inq, locale)
      await colleagueSaves(inq, COLLEAGUE)

      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([])
      expect(alerts()).toMatch(TEXT_CHANGED[locale])
      expect(await bodies(inq, 'DRAFT')).toEqual([COLLEAGUE])

      await open(surface, [inq], locale)
      expect(textIn(surface)).toBe(COLLEAGUE)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([COLLEAGUE])
    })

    it.each(SURFACES)('%s: a changed subject counts as changed text', async (surface) => {
      const inq = await inquiry()
      await openSaved(surface, inq)
      await colleagueSaves(inq, SAVED, 'Re: lamps, corrected order number')
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([])
      expect(alerts()).toMatch(TEXT_CHANGED.en)
    })

    it.each(SURFACES.flatMap((surface) => [[surface, 'save'] as const, [surface, 'send'] as const]))(
      "%s: my edited text does not overwrite the colleague's newer text when I press %s",
      async (surface, button) => {
        const inq = await inquiry()
        await openSaved(surface, inq)
        await colleagueSaves(inq, COLLEAGUE)

        await type(surface, EDITED)
        await press(ON[surface][button])
        expect(await bodies(inq, 'DRAFT')).toEqual([COLLEAGUE])
        expect(await mailed(inq)).toEqual([])
        expect(alerts()).toMatch(TEXT_CHANGED.en)
        expect(textIn(surface)).toBe(EDITED)
      },
    )

    it.each(SURFACES)('%s: my first draft does not overwrite the one a colleague started meanwhile', async (surface) => {
      const inq = await inquiry(null)
      await open(surface, [inq])
      await colleagueSaves(inq, COLLEAGUE)

      await fill(ON[surface].subject, 'Re: lamps')
      await type(surface, EDITED)
      await press(ON[surface].save)
      expect(await bodies(inq, 'DRAFT')).toEqual([COLLEAGUE])
      expect(alerts()).toMatch(TEXT_CHANGED.en)
      expect(textIn(surface)).toBe(EDITED)
    })

    it.each(SURFACES)('%s: working alone, I can save twice, edit and send without being stopped', async (surface) => {
      const inq = await inquiry()
      await openSaved(surface, inq)
      for (const text of [EDITED, COLLEAGUE]) {
        await type(surface, text)
        await press(ON[surface].save)
        expect(await bodies(inq, 'DRAFT')).toEqual([text])
        expect(alerts()).toBe('')
      }
      await type(surface, FOLLOW_UP)
      await press(ON[surface].send)
      expect(await mailed(inq)).toEqual([FOLLOW_UP])
    })
  })
})
