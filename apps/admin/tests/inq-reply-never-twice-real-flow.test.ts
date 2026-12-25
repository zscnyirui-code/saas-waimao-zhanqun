// @vitest-environment happy-dom
// D2-09 / D3: the buyer is never answered twice by accident: from a screen that could not load the saved reply, after a mail
// that may have arrived, by resending an old failure, after a reload, or after the answer to a save was lost.
// Real pages, route handlers and database; only the mail provider's HTTP endpoint is a stub.
import { randomUUID } from 'node:crypto'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

import { POST as resendDelivery } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend/route'
import { POST as retryDelivery } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/retry/route'
import { GET as listDeliveries } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'
import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as handOffReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-handoff/route'
import { POST as sendReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listInquiries } from '@/app/api/merchant/inquiries/route'
import RecoveryPage from '@/app/inquiries/notification-recovery/page'
import InquiryStudioPage from '@/app/inquiries/studio/page'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const SAVED = 'Saved text: we can ship 500 lamps.'
const EDITED = 'Edited text: we can ship 800 lamps.'
const COLLEAGUE = 'Colleague text: we can ship 100 lamps.'
const FOLLOW_UP = 'Follow-up text: the lamps left our factory.'

const ALREADY_ANSWERED: Record<Locale, RegExp> = {
  en: /\balready\b.{0,20}\b(answer|repl|sent)/i,
  'zh-CN': /已经?[^。，]{0,8}(回复|答复|发出|发送)/,
}
const TEXT_CHANGED: Record<Locale, RegExp> = {
  en: /\b(changed|updated|newer)\b/i,
  'zh-CN': /(已|被|有)[^。，]{0,8}(修改|更改|改动|更新|改过|变化|变动)/,
}
/** Why an old failure is not resent: the buyer has, or may have, a newer reply. */
const NEWER_REPLY: Record<Locale, RegExp> = {
  en: /\b(newer|later|already|another|since)\b[^.]{0,40}\b(repl|answer)/i,
  'zh-CN': /(更新|更晚|新|后来|之后|另一)[^。]{0,8}(回复|答复)|已经?[^。，]{0,8}(回复|答复)/,
}
const MAYBE: Record<Locale, RegExp> = { en: /\bmay (or may not )?have\b|\bmight have\b/i, 'zh-CN': /可能/ }
const SAYS_FAILED: Record<Locale, RegExp> = {
  en: /submission failed|send failed|(was|were) not sent|did not accept|could not be sent/i,
  'zh-CN': /发送失败|未成功|没有发出|未接收/,
}

type Surface = 'studio' | 'desktop' | 'mobile'
const SURFACES: readonly Surface[] = ['studio', 'desktop', 'mobile']
const LOCALES: readonly Locale[] = ['en', 'zh-CN']
const inBothLanguages = <T extends string>(names: readonly T[]) => names.flatMap((name) => LOCALES.map((locale) => [name, locale] as const))
const ON: Record<Surface, Record<'subject' | 'body' | 'send' | 'save', string>> = {
  studio: {
    subject: '[data-draft-subject="true"]',
    body: 'textarea[data-draft-body="true"]',
    send: '[data-studio-action="approve-send"]',
    save: '[data-studio-action="save-draft"]',
  },
  desktop: {
    subject: '[data-inquiry-draft-field="subject"]',
    body: 'textarea[data-inquiry-draft-field="body"]',
    send: '[data-inquiry-studio-action="approve-send"]',
    save: '[data-inquiry-studio-action="save-draft"]',
  },
  mobile: {
    subject: 'input[name="subject"]',
    body: 'textarea[name="body"]',
    send: '[data-action="send-reply"]',
    save: '[data-action="save-draft"]',
  },
}

interface Inquiry {
  readonly id: string
  readonly draftId: string
  readonly buyer: string
  readonly email: string
  readonly body: string
}
interface ApiAnswer {
  readonly reason?: string
  readonly draft?: { readonly id: string; readonly version?: string }
  readonly outboundMessage?: { readonly id: string; readonly status: string }
}

describe('the buyer is never answered twice by accident', () => {
  let tdb: TestDb
  let owner: Session
  let colleague: Session
  let foreigner: Session
  let foreignBefore: unknown
  let root: Root | null = null
  let serial = 0

  // `arrives`: the mail is accepted although the answer is an error. An accepted key is not delivered a second time, and the
  // same key with other content is an error, as the provider documents it.
  const provider = {
    status: 200,
    arrives: false,
    attempts: [] as { key: string; to: string; replyTo: string; text: string }[],
    accepted: [] as { key: string; to: string; replyTo: string; subject: string; text: string }[],
  }
  // the network between the page and the server
  const net = { busy: 0, fail: '', loseAnswerOf: '', requests: [] as { action: string; path: string; method: string; body: string }[] }

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(slug: string): Promise<string> {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    return tenant?.id ?? ''
  }

  async function member(email: string, role: string, tenantId: string): Promise<Session> {
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, user?.id, role])
    return { tenantId, userId: user?.id ?? '' }
  }

  const api = (path: string, method: string, body: string) => {
    const [, , , , inquiryId = '', action = '', deliveryId = '', step = ''] = path.split('/')
    const request = {
      url: `${ORIGIN}${path}`,
      method,
      headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
      body: new Response(body).body,
    } as unknown as Request
    const context = { params: Promise.resolve({ inquiryId }) }
    const delivery = { params: Promise.resolve({ inquiryId, deliveryId }) }
    if (inquiryId === '') return listInquiries(request as never)
    if (action === '') return readInquiry(request, context)
    if (action === 'reply-draft') return saveDraft(request, context)
    if (action === 'reply-send') return sendReply(request, context)
    if (action === 'reply-handoff') return handOffReply(request, context)
    if (action === 'deliveries' && step === 'resend') return resendDelivery(request, delivery)
    if (action === 'deliveries' && step === 'retry') return retryDelivery(request, delivery)
    if (action === 'deliveries') return listDeliveries(request, context)
    return Response.json({}, { status: 404 })
  }

  /** A request from another browser, or one that no screen makes. */
  async function call(by: Session, inquiryId: string, action: string, body: unknown): Promise<{ status: number; body: ApiAnswer }> {
    const mine = ctx.session
    ctx.session = by
    try {
      const res = await api(`/api/merchant/inquiries/${inquiryId}/${action}`, action === 'reply-draft' ? 'PUT' : 'POST', JSON.stringify(body))
      return { status: res.status, body: (await res.json()) as ApiAnswer }
    } finally {
      ctx.session = mine
    }
  }
  const reply = (body: string) => ({ language: 'en', tone: 'DETAILED', subject: 'Re: lamps', body, pendingFields: [] })
  const newKey = () => `other-browser-${randomUUID()}`

  async function saves(by: Session, inq: Inquiry, body: string): Promise<string> {
    const res = await call(by, inq.id, 'reply-draft', reply(body))
    expect(res.status).toBe(200)
    return res.body.draft?.id ?? ''
  }
  /** Sends the draft while the provider answers `status`; returns the id of the mail row. */
  async function sends(by: Session, inq: Inquiry, draftId = inq.draftId, status = 200): Promise<string> {
    provider.status = status
    const res = await call(by, inq.id, 'reply-send', { draftId, idempotencyKey: newKey() })
    provider.status = 200
    expect([res.status, res.body.outboundMessage?.status]).toEqual([200, status === 200 ? 'SENT' : 'FAILED'])
    return res.body.outboundMessage?.id ?? ''
  }
  const resends = (by: Session, inq: Inquiry, mailId: string, body: unknown = { mode: 'original' }) => call(by, inq.id, `deliveries/${mailId}/resend`, body)

  /** An inquiry assigned to `by`; with a saved reply unless `body` is null. */
  async function inquiry(body: string | null = SAVED, by = owner, buyerEmail?: string): Promise<Inquiry> {
    serial += 1
    const id = randomUUID()
    const buyer = `Buyer${serial}x`
    const email = buyerEmail ?? `buyer${serial}@lumen-trade.example`
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, assignee_id)
       VALUES ($1, $2, 'MANUAL', $3, $3, $4, 'Need lamps', $5)`,
      [id, by.tenantId, buyer, email, by.userId],
    )
    const inq = { id, draftId: '', buyer, email, body: body ?? '' }
    return body === null ? inq : { ...inq, draftId: await saves(by, inq, body) }
  }

  const received = (inq: Inquiry) => provider.accepted.filter((mail) => mail.to === inq.email).map((mail) => mail.text)
  const attempts = (inq: Inquiry) => provider.attempts.filter((mail) => mail.to === inq.email)
  const rows = (inq: Inquiry) =>
    sql<{ status: string; body_text: string }>('SELECT status, body_text FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at', [inq.id])
  const drafts = async (inq: Inquiry) =>
    (await sql<{ body: string }>(`SELECT body FROM reply_draft WHERE inquiry_id = $1 AND status = 'DRAFT' ORDER BY created_at`, [inq.id])).map((d) => d.body)

  /** Everything the second workspace has about its inquiries. */
  async function foreignRows() {
    const tables = ['inquiry', 'reply_draft', 'outbound_message', 'inquiry_event', 'audit_log', 'suppression_list']
    return Promise.all(
      tables.map(async (table) => [table, await sql(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE tenant_id = $1 ORDER BY id`, [foreigner.tenantId])]),
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const mine = await workspace('twice-a')
    owner = await member('owner@twice-a.test', 'OWNER', mine)
    colleague = await member('colleague@twice-a.test', 'ADMIN', mine)
    foreigner = await member('owner@twice-b.test', 'OWNER', await workspace('twice-b'))
    // more mails than the daily limit allows are sent below
    await sql('INSERT INTO inquiry_setting (tenant_id, daily_send_limit) VALUES ($1, 1000)', [mine])
    ctx.session = owner

    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://api.resend.com/emails') {
        const mail = JSON.parse(String(init?.body)) as { to: string[]; reply_to?: string; subject: string; text: string }
        const key = new Headers(init?.headers).get('idempotency-key') ?? ''
        const sent = { key, to: mail.to[0] ?? '', replyTo: mail.reply_to ?? '', subject: mail.subject, text: mail.text }
        provider.attempts.push(sent)
        const known = provider.accepted.findIndex((m) => m.key === sent.key)
        const before = provider.accepted[known]
        if (before && JSON.stringify(before) !== JSON.stringify(sent)) {
          return Response.json({ name: 'invalid_idempotent_request', message: 'key used with another payload' }, { status: 409 })
        }
        const takes = provider.status === 200 || provider.arrives
        if (takes && !before) provider.accepted.push(sent)
        if (provider.status !== 200) return Response.json({ message: 'refused' }, { status: provider.status })
        return Response.json({ id: `msg_${before ? known + 1 : provider.accepted.length}` })
      }
      const [, , , , inquiryId = '', named = ''] = url.split('/')
      const action = named || (inquiryId ? 'detail' : 'list')
      const method = init?.method ?? 'GET'
      const body = String(init?.body ?? '')
      net.busy += 1
      net.requests.push({ action, path: url, method, body })
      try {
        if (net.fail === action) return Response.json({ code: 'internal' }, { status: 500 })
        const res = await api(url, method, body)
        if (net.loseAnswerOf === action) throw new TypeError('network')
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

  beforeEach(async () => {
    // the second workspace always has a reply of its own on record; a test that adds to it takes the picture again
    if (serial === 0) await sends(foreigner, await inquiry(SAVED, foreigner))
    foreignBefore = await foreignRows()
  })

  afterEach(async () => {
    Object.assign(net, { fail: '', loseAnswerOf: '', requests: [] })
    Object.assign(provider, { status: 200, arrives: false })
    ctx.locale = 'en'
    ctx.session = owner
    await quiet()
    await close()
    expect(await foreignRows()).toEqual(foreignBefore)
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
  // the studio's card about notification mail has banners of its own, which are not about the reply
  const texts = (selector: string) =>
    [...document.querySelectorAll(selector)]
      .filter((node) => !node.closest('[data-inquiry-notification-state]'))
      .map((node) => node.textContent ?? '')
      .join('\n')
  const alerts = () => texts('[role="alert"], [data-studio-feedback="error"], [data-recovery-error]')
  /** What the page says about the reply; in the studio also the badge beside the buyer's name. */
  const said = () => texts('[role="alert"], [role="status"], [data-studio-feedback], [data-inq-detail-pane] header')
  const lastBody = (action: string, method: string) =>
    JSON.parse(net.requests.filter((r) => r.action === action && r.method === method).at(-1)?.body ?? '{}') as Record<string, unknown>

  /** Waits until no request is running any more. */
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

  /** The studio shows a preview until "edit" is pressed. */
  async function openEditor(surface: Surface) {
    if (surface === 'studio' && !find(ON.studio.body)) await click('[data-studio-action="edit-draft"]')
  }

  async function render(node: ReactNode) {
    if (root) await close()
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root?.render(node))
  }

  /** Loads the page anew and opens the inquiry with its editor. */
  async function open(surface: Surface, inq: Inquiry, locale: Locale = 'en') {
    ctx.locale = locale
    const row = (selector: string) => {
      const found = [...document.querySelectorAll<HTMLElement>(selector)].find((node) => node.textContent?.includes(inq.buyer))
      if (!found) throw new Error(`no row for ${inq.buyer}`)
      return found
    }
    if (surface === 'studio') {
      await render(await InquiryStudioPage())
      await quiet()
      await act(async () => row('[data-inquiry-select]').click())
    }
    if (surface === 'desktop') {
      const item = {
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
      }
      await render(
        h(SalesInquiriesDesktop, { locale, escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items: [item], liveEnabled: true }),
      )
      await act(async () => row('li button').click())
      await click('[data-action="open-inquiry-studio"]')
    }
    if (surface === 'mobile') await render(h(MobileInquiryDetail, { key: randomUUID(), inquiryId: inq.id, locale }))
    await quiet()
    await openEditor(surface)
  }

  /** The same, but the saved reply cannot be read: the drawer's request fails, or the studio falls back to the list. */
  async function openBlind(surface: Surface, inq: Inquiry, locale: Locale = 'en') {
    if (surface === 'studio') ctx.getDb.mockRejectedValueOnce(new Error('connection lost'))
    else net.fail = 'detail'
    await open(surface, inq, locale)
    net.fail = ''
    expect(net.requests.map((r) => r.action)).toContain(surface === 'studio' ? 'list' : 'detail')
    expect(textIn(surface)).toBe('')
  }

  const BLIND = ['studio', 'desktop'] as const

  describe('1. a screen that could not load the saved reply', () => {
    // the drawer offers "send" only once a draft is stored
    const PRESSES = [
      ['studio', 'save'],
      ['studio', 'send'],
      ['desktop', 'save'],
    ] as const
    const EVERY = PRESSES.flatMap(([surface, button]) => LOCALES.map((locale) => [surface, button, locale] as const))

    it.each(EVERY)('%s, %s, %s: a colleague has answered: nothing is stored or mailed', async (surface, button, locale) => {
      const inq = await inquiry()
      await sends(colleague, inq)
      await openBlind(surface, inq, locale)
      await fill(ON[surface].subject, 'Re: lamps')
      await type(surface, EDITED)
      await press(ON[surface][button])
      const refusal = alerts()
      // whichever button comes next
      await press(ON[surface].send)
      expect(received(inq)).toEqual([SAVED])
      expect(refusal).toMatch(ALREADY_ANSWERED[locale])
      expect(await rows(inq)).toEqual([{ status: 'SENT', body_text: SAVED }])
      expect(await drafts(inq)).toEqual([])
      expect(textIn(surface)).toBe(EDITED)
      expect(lastBody('reply-draft', 'PUT').version).toBeNull()
    })

    it.each(EVERY)("%s, %s, %s: a colleague's draft is neither overwritten nor mailed", async (surface, button, locale) => {
      const inq = await inquiry(null)
      await saves(colleague, inq, COLLEAGUE)
      await openBlind(surface, inq, locale)
      await fill(ON[surface].subject, 'Re: lamps')
      await type(surface, EDITED)
      await press(ON[surface][button])
      const refusal = alerts()
      await press(ON[surface].send)
      expect(received(inq)).toEqual([])
      expect(refusal).toMatch(TEXT_CHANGED[locale])
      expect(await rows(inq)).toEqual([])
      expect(await drafts(inq)).toEqual([COLLEAGUE])
      expect(textIn(surface)).toBe(EDITED)
      expect(lastBody('reply-draft', 'PUT').version).toBeNull()
    })

    it.each(BLIND)('%s: the first reply to an unanswered inquiry is stored and goes out once', async (surface) => {
      const inq = await inquiry(null)
      await openBlind(surface, inq)
      await fill(ON[surface].subject, 'Re: lamps')
      await type(surface, EDITED)
      await press(ON[surface].save)
      expect(alerts()).toBe('')
      expect(await drafts(inq)).toEqual([EDITED])
      await press(ON[surface].send)
      await press(ON[surface].send)
      expect(received(inq)).toEqual([EDITED])
      expect(await rows(inq)).toEqual([{ status: 'SENT', body_text: EDITED }])
    })

    it('API: a save with version null is refused for a draft, an answer and a mail that may have arrived, and accepted without any', async () => {
      const drafted = await inquiry()
      const answered = await inquiry()
      await sends(colleague, answered)
      const maybe = await inquiry()
      await sends(colleague, maybe, maybe.draftId, 503)
      const save = async (inq: Inquiry, by = owner) => {
        const res = await call(by, inq.id, 'reply-draft', { ...reply(EDITED), version: null })
        return [res.status, res.body.reason]
      }
      expect(await save(drafted)).toEqual([409, 'draft_changed'])
      expect(await save(answered)).toEqual([409, 'already_answered'])
      expect(await save(maybe)).toEqual([409, 'maybe_sent'])
      expect(await drafts(drafted)).toEqual([SAVED])
      expect([...(await drafts(answered)), ...(await drafts(maybe))]).toEqual([])

      const fresh = await inquiry(null)
      expect((await save(fresh, foreigner))[0]).toBe(404)
      expect(await drafts(fresh)).toEqual([])
      expect((await save(fresh))[0]).toBe(200)
      expect(await drafts(fresh)).toEqual([EDITED])
    })

    it('API: a send with version null does not mail a reply the screen never saw', async () => {
      const inq = await inquiry(null)
      const draftId = await saves(colleague, inq, COLLEAGUE)
      const body = { draftId, version: null, idempotencyKey: newKey() }
      const refused = await call(owner, inq.id, 'reply-send', body)
      expect([refused.status, refused.body.reason]).toEqual([409, 'draft_changed'])
      expect((await call(foreigner, inq.id, 'reply-send', body)).status).toBe(404)
      expect(received(inq)).toEqual([])
      expect(await drafts(inq)).toEqual([COLLEAGUE])

      await sends(colleague, inq, draftId)
      const late = await call(owner, inq.id, 'reply-send', body)
      expect([late.status, late.body.reason]).toEqual([409, 'already_answered'])
      expect(received(inq)).toEqual([COLLEAGUE])
    })
  })

  describe('2. a reply that may have arrived', () => {
    async function sendUnanswered(surface: Surface, inq: Inquiry, locale: Locale = 'en') {
      await open(surface, inq, locale)
      expect(textIn(surface)).toBe(SAVED)
      Object.assign(provider, { status: 503, arrives: true })
      await press(ON[surface].send)
      Object.assign(provider, { status: 200, arrives: false })
      expect(attempts(inq)).toHaveLength(1)
    }
    /** After a reload; the drawer takes the text over as a new draft when it is saved. */
    async function sendAgain(surface: Surface) {
      if (surface === 'desktop') await press(ON.desktop.save)
      await press(ON[surface].send)
    }

    it.each(inBothLanguages(BLIND))('%s, %s: a reload still says it may have arrived, not that it failed', async (surface, locale) => {
      const inq = await inquiry()
      await sendUnanswered(surface, inq, locale)
      await open(surface, inq, locale)
      expect(said()).toMatch(MAYBE[locale])
      expect(said()).not.toMatch(SAYS_FAILED[locale])
      expect(textIn(surface)).toBe(SAVED)
    })

    it.each(inBothLanguages(BLIND))('%s, %s: a refused reply still says failed after a reload', async (surface, locale) => {
      const inq = await inquiry()
      await sends(owner, inq, inq.draftId, 422)
      await open(surface, inq, locale)
      expect(said()).toMatch(SAYS_FAILED[locale])
      expect(said()).not.toMatch(MAYBE[locale])
    })

    it.each(BLIND)('%s: the unchanged text sent again carries the first key, however often, and reaches the buyer once', async (surface) => {
      const inq = await inquiry()
      await sendUnanswered(surface, inq)
      await open(surface, inq)
      Object.assign(provider, { status: 503, arrives: true })
      await sendAgain(surface)
      Object.assign(provider, { status: 200, arrives: false })
      await open(surface, inq)
      await sendAgain(surface)
      const [first, ...later] = attempts(inq)
      expect(first?.key).toBeTruthy()
      expect(later).toEqual([first, first])
      expect(received(inq)).toEqual([SAVED])
    })

    it.each(BLIND)('%s: changed text is another mail with a key of its own', async (surface) => {
      const inq = await inquiry()
      // sent by a colleague, whose keys never collide with the ones this screen makes
      await sends(colleague, inq, inq.draftId, 503)
      await open(surface, inq)
      await type(surface, EDITED)
      await sendAgain(surface)
      const [first, second, ...more] = attempts(inq)
      expect(more).toEqual([])
      expect(second?.text).toBe(EDITED)
      expect(second?.key).not.toBe(first?.key)
      expect(received(inq)).toEqual([EDITED])
    })

    it('the same text to the same buyer from another workspace, or for another inquiry, does not share a key', async () => {
      const inq = await inquiry()
      const theirs = await inquiry(SAVED, foreigner, inq.email)
      await sends(foreigner, theirs, theirs.draftId, 503)
      foreignBefore = await foreignRows()
      const other = await inquiry(SAVED, owner, inq.email)
      await sends(owner, other, other.draftId, 503)
      await sends(owner, inq)
      expect(new Set(attempts(inq).map((mail) => mail.key)).size).toBe(3)
    })
  })

  // Answers go to the member who sends, so a colleague's mail under the first key is not the same request to the provider.
  describe('2b. a colleague sends that text again and the provider answers 409', () => {
    const failures = (inq: Inquiry) =>
      sql<{ status: string; reason: string | null }>(
        'SELECT status, left(failure_reason, 21) AS reason FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at',
        [inq.id],
      )
    const REFUSED_KEY = [
      { status: 'FAILED', reason: 'provider_rejected:503' },
      { status: 'FAILED', reason: 'provider_rejected:409' },
    ]

    /** The first mail reached the buyer, but the provider answered 503. */
    async function arrivedUnconfirmed(): Promise<{ inq: Inquiry; mailId: string }> {
      const inq = await inquiry()
      provider.arrives = true
      const mailId = await sends(owner, inq, inq.draftId, 503)
      provider.arrives = false
      expect(received(inq)).toEqual([SAVED])
      return { inq, mailId }
    }
    function expectKeyRefused(inq: Inquiry) {
      const [first, second, ...more] = attempts(inq)
      expect(more).toEqual([])
      expect(second).toEqual({ ...first, replyTo: 'colleague@twice-a.test' })
      expect(first?.replyTo).toBe('owner@twice-a.test')
    }
    /** The colleague's screen, loaded after the first mail, sends the unchanged text. */
    async function colleagueSends(surface: Surface, inq: Inquiry, locale: Locale) {
      ctx.session = colleague
      await open(surface, inq, locale)
      expect(textIn(surface)).toBe(SAVED)
      if (surface !== 'studio') await press(ON[surface].save)
      // the warning from loading is gone; what is read below comes from the send
      if (surface !== 'studio') expect(said()).not.toMatch(MAYBE[locale])
      await press(ON[surface].send)
      expectKeyRefused(inq)
      expect(await failures(inq)).toEqual(REFUSED_KEY)
    }

    it.each(inBothLanguages(SURFACES))('%s, %s: says it may have arrived, at once and after a reload, never that it failed', async (surface, locale) => {
      const { inq } = await arrivedUnconfirmed()
      await colleagueSends(surface, inq, locale)
      expect(said()).toMatch(MAYBE[locale])
      expect(said()).not.toMatch(SAYS_FAILED[locale])
      await open(surface, inq, locale)
      expect(said()).toMatch(MAYBE[locale])
      expect(said()).not.toMatch(SAYS_FAILED[locale])
      expect(received(inq)).toEqual([SAVED])
    })

    it.each(inBothLanguages(SURFACES))('%s, %s: an edited reply is not sent before the page was loaded with that warning', async (surface, locale) => {
      const { inq } = await arrivedUnconfirmed()
      await colleagueSends(surface, inq, locale)
      await openEditor(surface)
      await type(surface, EDITED)
      await press(ON[surface].send)
      await press(ON[surface].send)
      expect(attempts(inq)).toHaveLength(2)
      expect(received(inq)).toEqual([SAVED])
      expect(alerts()).toMatch(MAYBE[locale])
      expect(textIn(surface)).toBe(EDITED)
      expect(await drafts(inq)).toEqual([])

      // after the warning, a member who still wants to send may do so, once
      await open(surface, inq, locale)
      expect(said()).toMatch(MAYBE[locale])
      await type(surface, EDITED)
      if (surface !== 'studio') await press(ON[surface].save)
      await press(ON[surface].send)
      const replay = lastBody('reply-send', 'POST')
      expect((await call(colleague, inq.id, 'reply-send', replay)).status).toBe(409)
      expect((await call(foreigner, inq.id, 'reply-send', replay)).status).toBe(404)
      expect(received(inq)).toEqual([SAVED, EDITED])
    })

    it('API: after the 409 a save by a screen that saw no reply is refused each time, and a stranger finds nothing', async () => {
      const { inq } = await arrivedUnconfirmed()
      const draftId = await saves(colleague, inq, SAVED)
      const body = { draftId, idempotencyKey: newKey() }
      expect((await call(foreigner, inq.id, 'reply-send', body)).status).toBe(404)
      expect(attempts(inq)).toHaveLength(1)
      expect((await call(colleague, inq.id, 'reply-send', body)).body.outboundMessage).toMatchObject({ status: 'FAILED', maybeSent: true })
      expectKeyRefused(inq)
      const again = await call(colleague, inq.id, 'reply-send', body)
      expect([again.status, again.body.reason]).toEqual([409, 'maybe_sent'])
      expect(attempts(inq)).toHaveLength(2)
      expect(await failures(inq)).toEqual(REFUSED_KEY)

      const blind = { ...reply(EDITED), version: null }
      for (let press = 0; press < 2; press += 1) {
        const refused = await call(owner, inq.id, 'reply-draft', blind)
        expect([refused.status, refused.body.reason]).toEqual([409, 'maybe_sent'])
      }
      expect((await call(foreigner, inq.id, 'reply-draft', blind)).status).toBe(404)
      expect(await drafts(inq)).toEqual([])
      expect(received(inq)).toEqual([SAVED])
    })

    it("API: a colleague's resend from the delivery list repeats the first mail exactly, so it is confirmed and arrives once", async () => {
      const { inq, mailId } = await arrivedUnconfirmed()
      expect((await resends(foreigner, inq, mailId)).status).toBe(404)
      expect(attempts(inq)).toHaveLength(1)
      for (let press = 0; press < 2; press += 1) expect((await resends(colleague, inq, mailId)).status).toBe(200)
      const [first, ...later] = attempts(inq)
      expect(later).toEqual([first])
      expect((await rows(inq)).map((mail) => mail.status)).toEqual(['FAILED', 'SENT'])
      expect(received(inq)).toEqual([SAVED])
    })
  })

  describe('2c. the studio card and badge right after a send, without a reload', () => {
    const card = () => el('[data-inq-state-card="send_failed_retry"]').textContent ?? ''
    const badge = () => el('[data-inq-detail-pane] header h2 + span').textContent ?? ''

    it.each([
      ['en', 503, 'May have been sent', 'The reply may or may not have reached the buyer'],
      ['zh-CN', 503, '可能已发出', '这封回复可能已经发到买家，也可能没有'],
    ] as const)('%s: provider said %i: both say it may have arrived', async (locale, status, onBadge, onCard) => {
      const inq = await inquiry()
      await open('studio', inq, locale)
      Object.assign(provider, { status, arrives: true })
      await press(ON.studio.send)
      expect(badge()).toBe(onBadge)
      expect(card()).toContain(onCard)
      expect(`${badge()} ${card()}`).not.toMatch(SAYS_FAILED[locale])
      expect(received(inq)).toEqual([SAVED])
    })

    it.each(LOCALES)('%s: a mail the provider refused still says failed on both', async (locale) => {
      const inq = await inquiry()
      await open('studio', inq, locale)
      provider.status = 422
      await press(ON.studio.send)
      expect(badge()).toMatch(SAYS_FAILED[locale])
      expect(card()).toMatch(SAYS_FAILED[locale])
      expect(`${badge()} ${card()}`).not.toMatch(MAYBE[locale])
      expect(received(inq)).toEqual([])
    })
  })

  describe('3. an old failed reply and a newer one', () => {
    const PLACES = ['studio', 'recovery'] as const
    async function openFailures(place: (typeof PLACES)[number], inq: Inquiry, locale: Locale) {
      if (place === 'studio') return open('studio', inq, locale)
      ctx.locale = locale
      await render(await RecoveryPage({ searchParams: Promise.resolve({ inquiryId: inq.id }) }))
      await quiet()
    }
    const RESEND = { studio: '[data-delivery-retry]', recovery: '[data-recovery-action="resend-original"]' }

    it.each(inBothLanguages(PLACES).flatMap((where) => [200, 503].map((status) => [...where, status] as const)))(
      '%s, %s: resending is refused with the reason after a newer reply (provider said %i)',
      async (place, locale, status) => {
        const inq = await inquiry()
        await sends(colleague, inq, inq.draftId, 422)
        await openFailures(place, inq, locale)
        await sends(colleague, inq, await saves(colleague, inq, COLLEAGUE), status)

        const before = await rows(inq)
        await press(RESEND[place])
        expect(attempts(inq).map((mail) => mail.text)).toEqual([SAVED, COLLEAGUE])
        expect(alerts()).toMatch(NEWER_REPLY[locale])
        expect(await rows(inq)).toEqual(before)
        expect(await drafts(inq)).toEqual([])
      },
    )

    it.each([
      ['to the same address', { mode: 'original' }],
      ['to another address', { mode: 'fallback', fallbackEmail: 'second-inbox@lumen-trade.example' }],
    ])('API: resending %s is refused each time, for a member and for a stranger', async (_name, body) => {
      const inq = await inquiry()
      const failed = await sends(colleague, inq, inq.draftId, 422)
      await sends(colleague, inq, await saves(colleague, inq, COLLEAGUE))
      const mails = provider.attempts.length
      expect((await resends(foreigner, inq, failed, body)).status).toBe(404)
      for (let press = 0; press < 2; press += 1) {
        const res = await resends(owner, inq, failed, body)
        expect(res.status).toBe(409)
        expect(res.body.reason).toBeTruthy()
      }
      expect(provider.attempts).toHaveLength(mails)
      expect(await rows(inq)).toHaveLength(2)
    })

    it("API: a newer reply that left through the member's own mailbox counts too", async () => {
      const inq = await inquiry()
      const failed = await sends(colleague, inq, inq.draftId, 422)
      const draftId = await saves(colleague, inq, COLLEAGUE)
      expect((await call(colleague, inq.id, 'reply-handoff', { draftId, via: 'COPY' })).status).toBe(200)
      expect((await resends(owner, inq, failed)).status).toBe(409)
      expect(received(inq)).toEqual([])
    })

    it('API: without a newer reply that left, a failed or uncertain mail can still be resent, once', async () => {
      const plain = await inquiry()
      const uncertain = await inquiry()
      const bothFailed = await inquiry()
      const stillDraft = await inquiry()
      const plainMail = await sends(colleague, plain, plain.draftId, 422)
      const uncertainMail = await sends(colleague, uncertain, uncertain.draftId, 503)
      const olderMail = await sends(colleague, bothFailed, bothFailed.draftId, 422)
      await sends(colleague, bothFailed, await saves(colleague, bothFailed, COLLEAGUE), 422)
      const draftMail = await sends(colleague, stillDraft, stillDraft.draftId, 422)
      await saves(colleague, stillDraft, COLLEAGUE)
      // a newer reply of another workspace to the same buyer is nobody's business here
      await sends(foreigner, await inquiry(FOLLOW_UP, foreigner, plain.email))
      foreignBefore = await foreignRows()

      for (const [inq, mailId] of [
        [plain, plainMail],
        [uncertain, uncertainMail],
        [bothFailed, olderMail],
        [stillDraft, draftMail],
      ] as const) {
        expect((await resends(owner, inq, mailId)).status).toBe(200)
        expect((await resends(colleague, inq, mailId)).status).toBe(200)
        expect(received(inq).filter((text) => text !== FOLLOW_UP)).toEqual([SAVED])
        expect((await rows(inq)).filter((mail) => mail.status === 'SENT')).toEqual([{ status: 'SENT', body_text: SAVED }])
      }
    })

    it.each(SURFACES.flatMap((surface) => LOCALES.flatMap((locale) => [SAVED, EDITED].map((text) => [surface, locale, text] as const))))(
      "%s, %s: a colleague's resend was delivered after this screen was loaded: my reply is refused (%s)",
      async (surface, locale, text) => {
        const inq = await inquiry(COLLEAGUE)
        const failed = await sends(colleague, inq, inq.draftId, 422)
        await saves(owner, inq, SAVED)
        await open(surface, inq, locale)
        expect(textIn(surface)).toBe(SAVED)
        expect((await resends(colleague, inq, failed)).status).toBe(200)
        expect(received(inq)).toEqual([COLLEAGUE])

        if (text !== SAVED) await type(surface, text)
        await press(ON[surface].send)
        expect(received(inq)).toEqual([COLLEAGUE])
        expect(alerts()).toMatch(ALREADY_ANSWERED[locale])
        await press(ON[surface].send)
        expect(received(inq)).toEqual([COLLEAGUE])
        expect(textIn(surface)).toBe(text)
        expect(await drafts(inq)).toEqual([SAVED])

        // once the page has shown that answer, the same text is a follow-up
        await open(surface, inq, locale)
        await press(ON[surface].send)
        expect(received(inq)).toEqual([COLLEAGUE, SAVED])
      },
    )
  })

  describe('4. the first studio send after a reload', () => {
    it.each([
      ['went out', 200, [SAVED, FOLLOW_UP]],
      ['was refused by the provider', 422, [FOLLOW_UP]],
    ] as const)('goes out with one press when the send before it %s, and a replay of it mails nothing', async (_name, status, mails) => {
      const inq = await inquiry()
      await open('studio', inq)
      provider.status = status
      await press(ON.studio.send)
      provider.status = 200
      expect(attempts(inq)).toHaveLength(1)

      await open('studio', inq)
      await type('studio', FOLLOW_UP)
      await press(ON.studio.send)
      expect(alerts()).toBe('')
      expect(received(inq)).toEqual(mails)

      const replay = lastBody('reply-send', 'POST')
      expect((await call(owner, inq.id, 'reply-send', replay)).status).toBe(409)
      expect((await call(foreigner, inq.id, 'reply-send', replay)).status).toBe(404)
      expect(received(inq)).toEqual(mails)

      // and once more after another reload
      await open('studio', inq)
      await type('studio', EDITED)
      await press(ON.studio.send)
      expect(received(inq)).toEqual([...mails, EDITED])
    })
  })

  describe('5. the answer to my own save was lost', () => {
    /** The text is stored, but the page could not tell. */
    async function saveUnanswered(surface: Surface, inq: Inquiry) {
      await fill(ON[surface].subject, 'Re: lamps')
      await type(surface, EDITED)
      // the drawer starts a first reply with an open price, which blocks sending until it is confirmed
      if (find('[data-inquiry-studio-action="clear-pending-fields"]')) await click('[data-inquiry-studio-action="clear-pending-fields"]')
      net.loseAnswerOf = 'reply-draft'
      await press(ON[surface].save)
      net.loseAnswerOf = ''
      expect(await drafts(inq)).toEqual([EDITED])
    }

    it.each(SURFACES.flatMap((surface) => [[surface, 'an existing draft', SAVED] as const, [surface, 'the first draft', null] as const]))(
      '%s, %s: saving the same text again succeeds, and one mail goes out',
      async (surface, _name, stored) => {
        const inq = await inquiry(stored)
        await open(surface, inq)
        await saveUnanswered(surface, inq)
        await press(ON[surface].save)
        expect(alerts()).toBe('')
        expect(await drafts(inq)).toEqual([EDITED])

        const replay = lastBody('reply-draft', 'PUT')
        expect((await call(foreigner, inq.id, 'reply-draft', replay)).status).toBe(404)
        await press(ON[surface].send)
        expect(received(inq)).toEqual([EDITED])
        // the lost request arriving late does not start another reply
        const late = await call(owner, inq.id, 'reply-draft', replay)
        expect([late.status, late.body.reason]).toEqual([409, 'already_answered'])
        expect(await drafts(inq)).toEqual([])
      },
    )

    it.each(inBothLanguages(SURFACES))('%s, %s: other text a colleague stored meanwhile is not overwritten', async (surface, locale) => {
      const inq = await inquiry()
      await open(surface, inq, locale)
      await saveUnanswered(surface, inq)
      await saves(colleague, inq, COLLEAGUE)
      await press(ON[surface].save)
      expect(alerts()).toMatch(TEXT_CHANGED[locale])
      await press(ON[surface].send)
      expect(await drafts(inq)).toEqual([COLLEAGUE])
      expect(received(inq)).toEqual([])
      expect(textIn(surface)).toBe(EDITED)
    })

    it.each(SURFACES)('%s: a colleague sent that very text meanwhile: saving it again starts no second reply', async (surface) => {
      const inq = await inquiry()
      await open(surface, inq)
      await saveUnanswered(surface, inq)
      await sends(colleague, inq)
      await press(ON[surface].save)
      expect(alerts()).toMatch(ALREADY_ANSWERED.en)
      await press(ON[surface].send)
      expect(await drafts(inq)).toEqual([])
      expect(received(inq)).toEqual([EDITED])
    })

    it.each(SURFACES)("%s: a colleague's resend was delivered meanwhile: the saved text still does not go out unseen", async (surface) => {
      const inq = await inquiry(COLLEAGUE)
      const failed = await sends(colleague, inq, inq.draftId, 422)
      await open(surface, inq)
      await saveUnanswered(surface, inq)
      expect((await resends(colleague, inq, failed)).status).toBe(200)
      await press(ON[surface].save)
      await press(ON[surface].send)
      expect(received(inq)).toEqual([COLLEAGUE])
      const refusal = alerts()
      expect(ALREADY_ANSWERED.en.test(refusal) || TEXT_CHANGED.en.test(refusal)).toBe(true)
    })
  })
})
