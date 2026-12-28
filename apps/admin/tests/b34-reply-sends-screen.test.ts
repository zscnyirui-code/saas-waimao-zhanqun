// @vitest-environment happy-dom
// Batch 34: the buyer receives exactly what is on screen. Every reply box, through the real routes, on real migrations.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as send } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { REPLY_SEEN_HEADER, replyMark } from '@/lib/reply-seen'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

const uid = (n: number) => `b3410000-4444-4000-8000-${String(n).padStart(12, '0')}`
const boss = { tenantId: uid(1), userId: uid(11) }

let tdb: TestDb
let inquiryNo = 100
let failSave = false
/** what a colleague does in the moment between this box's save and its send */
let betweenSaveAndSend: (() => Promise<unknown>) | null = null
/** what the mail provider answers */
let providerStatus = 200
/** how many model drafts this test has been given */
let drafts = 0
let root: Root
let host: HTMLDivElement

const sql = <R = Record<string, string>>(text: string, values: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [boss.tenantId, boss.userId])
    return (await tx.query<R>(text, values)).rows
  })

/** an inquiry with one saved reply */
async function seed() {
  const id = uid(inquiryNo++)
  await sql(
    `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, idempotency_key)
     VALUES ($1, $2, 'WEB_FORM', 'Jonas', 'jonas@buyer.example.test', 'Hello', $3)`,
    [id, boss.tenantId, `inquiry-key-b34-${inquiryNo}`],
  )
  await sql(
    `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, subject, body, created_by)
     VALUES ($1, $2, 'USER', 'DETAILED', 'es', 'Saved subject', 'Saved text', $3)`,
    [boss.tenantId, id, boss.userId],
  )
  return id
}
const outbound = (id: string) =>
  sql<{ subject: string; body: string; language: string }>(
    `SELECT o.subject, o.body_text AS body, d.language FROM outbound_message o JOIN reply_draft d ON d.id = o.reply_draft_id
      WHERE o.inquiry_id = $1::uuid AND o.kind = 'REPLY'`,
    [id],
  )

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'acme', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [boss.tenantId],
  )
  await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'boss@x.test', 'boss')", [boss.userId])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [boss.tenantId, boss.userId])
}, 120_000)
afterAll(async () => {
  await tdb.close()
})

beforeEach(() => {
  failSave = false
  betweenSaveAndSend = null
  providerStatus = 200
  drafts = 0
  vi.stubEnv('RESEND_API_KEY', '')
  who.session = boss
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === 'https://api.resend.com/emails')
      return providerStatus === 200 ? Response.json({ id: `mail-${++drafts}-${Math.random()}` }) : Response.json({ message: 'no' }, { status: providerStatus })
    if (url.includes('/ai-status')) return Response.json({ state: 'ready', upTo: null, price: null })
    if (url.includes('/ai-draft'))
      return Response.json({
        status: 'ok',
        charge: null,
        draft: {
          subject: 'Model subject',
          body: `Model text ${++drafts}`,
          translation: '',
          translationLocale: 'en',
          pendingFields: [{ key: 'ai_check', kind: 'OTHER', label: 'Read every sentence' }],
          requested: [],
          blank: [],
          removed: [],
          confirmed: [],
          confirmedSpans: [],
          translationDoubt: false,
        },
      })
    const match = /^\/api\/merchant\/inquiries\/([0-9a-f-]{36})(\/reply-draft|\/reply-send)?$/.exec(url.split('?')[0] ?? '')
    if (!match) return Response.json({ templates: [], items: [] })
    const [, inquiryId = '', action] = match
    const request = new Request(`https://admin.test${url}`, {
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      ...(init?.body ? { body: String(init.body) } : {}),
    })
    // the test DOM refuses to set the origin in the constructor
    request.headers.set('origin', 'https://admin.test')
    const context = { params: Promise.resolve({ inquiryId }) }
    if (action === '/reply-send') return send(request, context)
    if (action === '/reply-draft') {
      if (failSave) return Response.json({ error: 'internal' }, { status: 500 })
      const saved = await saveDraft(request, context)
      await betweenSaveAndSend?.()
      return saved
    }
    return readInquiry(request, context)
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const settle = async () => {
  for (let i = 0; i < 25; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 10))))
}
const press = async (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector)
  expect(element, selector).not.toBeNull()
  await act(async () => element?.click())
  await settle()
}
const type = async (selector: string, value: string) => {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  expect(field, selector).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
    field?.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const value = (selector: string) => document.querySelector<HTMLInputElement>(selector)?.value

const boxes = [
  {
    name: '/inquiries/[id]',
    subject: '#m-reply-subject',
    body: '#m-reply-body',
    approve: '[data-action="send-reply"]',
    notSaved: 'Nothing was sent',
    open: async (id: string) => {
      await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: id, locale: 'en', ai: { state: 'ready', upTo: null, price: null } })))
      await settle()
    },
  },
  {
    name: 'inbox drawer',
    subject: '[data-inquiry-draft-field="subject"]',
    body: '[data-inquiry-draft-field="body"]',
    approve: '[data-inquiry-studio-action="approve-send"]',
    notSaved: 'Nothing was sent',
    open: async (id: string) => {
      await act(async () =>
        root.render(
          h(SalesInquiriesDesktop, {
            locale: 'en',
            liveEnabled: true,
            escalationHref: '/inquiries/escalation',
            escalationLabel: 'Escalation',
            items: [{ id, company: 'Jonas', buyerName: 'Jonas', channel: 'WEB_FORM', status: 'processing', summary: 'Hello', receivedLabel: 'now' }],
          } as never),
        ),
      )
      await press('[data-action="open-inquiry-studio"]')
    },
  },
  {
    name: '/inquiries/studio',
    subject: '[data-draft-subject="true"]',
    body: '[data-draft-body="true"]',
    approve: '[data-studio-action="approve-send"]',
    notSaved: 'Nothing was sent',
    open: async (id: string) => {
      const detail = (await (await fetch(`/api/merchant/inquiries/${id}`)).json()) as { inquiry: object; draft: object }
      await act(async () =>
        root.render(
          h(InquiryStudioWorkbench, {
            locale: 'en',
            fetchTelemetry: false,
            initialSnapshot: {
              actorRole: 'OWNER',
              actorMemberId: boss.userId,
              initialSelectedInquiryId: id,
              inquiries: [{ ...detail.inquiry, isMine: true, draft: detail.draft }],
            },
          } as never),
        ),
      )
      await press('[data-studio-action="edit-draft"]')
    },
  },
]

describe.each(boxes)('$name sends what is on screen', (box) => {
  it('a colleague who saves between this save and the send has nothing of theirs sent', async () => {
    const id = await seed()
    await box.open(id)
    await type(box.body, 'My typed text')
    betweenSaveAndSend = () => sql("UPDATE reply_draft SET body = 'A colleague wrote this' WHERE inquiry_id = $1::uuid", [id])
    await press(box.approve)
    expect(await outbound(id)).toEqual([])
    expect(document.body.textContent).toContain('Someone else changed this reply')
  }, 60_000)

  it('a model-written reply goes out only after the member ticks the check', async () => {
    const id = await seed()
    await sql(
      `UPDATE reply_draft SET pending_fields = '[{"key":"ai_check","kind":"OTHER","label":"I have checked prices, terms and certificates"}]' WHERE inquiry_id = $1::uuid`,
      [id],
    )
    await box.open(id)
    await press(box.approve)
    expect(await outbound(id)).toEqual([])
    await press('[data-ai-check]')
    await press(box.approve)
    expect((await outbound(id)).map((m) => m.body)).toEqual(['Saved text'])
  }, 60_000)

  it('typed text and subject, not saved by hand, reach the buyer in the reply language', async () => {
    const id = await seed()
    await box.open(id)
    await type(box.subject, 'Typed subject')
    await type(box.body, 'Typed text that was never saved')
    await press(box.approve)
    expect(await outbound(id)).toEqual([{ subject: 'Typed subject', body: 'Typed text that was never saved', language: 'es' }])
  }, 60_000)

  it('a failed save sends nothing, keeps the text and says so', async () => {
    const id = await seed()
    await box.open(id)
    await type(box.body, 'Typed while the save fails')
    failSave = true
    await press(box.approve)
    expect(await outbound(id)).toEqual([])
    expect(value(box.body) ?? document.body.textContent).toContain('Typed while the save fails')
    expect(document.body.textContent).toContain(box.notSaved)
  }, 60_000)

  it.each([['with typed text'], ['with the box untouched']])(
    'a reply changed by someone else is not sent %s',
    async (how) => {
      const id = await seed()
      await box.open(id)
      if (how === 'with typed text') await type(box.body, 'My typed text')
      await sql("UPDATE reply_draft SET body = 'A colleague wrote this' WHERE inquiry_id = $1::uuid", [id])
      await press(box.approve)
      expect(await outbound(id)).toEqual([])
      expect(document.body.textContent).toContain('Someone else changed this reply')
      expect(await sql('SELECT body FROM reply_draft WHERE inquiry_id = $1::uuid', [id])).toEqual([{ body: 'A colleague wrote this' }])
    },
    60_000,
  )
})

/** asks the box for a model draft and puts it in, over typed text too */
async function aiDraft() {
  if (document.querySelector('[data-action="ai-price"]')) await press('[data-action="ai-price"]')
  await press('[data-ai-box] button')
  if (document.querySelector('[data-action="ai-use"]')) await press('[data-action="ai-use"]')
}

describe.each(boxes)('$name and a second model draft', (box) => {
  it('does not go out on the tick given to the first one', async () => {
    const id = await seed()
    await box.open(id)
    await aiDraft()
    await press('[data-ai-check]')
    await aiDraft()
    await press(box.approve)
    expect(await outbound(id)).toEqual([])
    expect(document.querySelector<HTMLInputElement>('[data-ai-check]')?.checked).toBe(false)
  }, 60_000)

  it('asks again when the paid answer is put back after a reload', async () => {
    const id = await seed()
    await box.open(id)
    await aiDraft()
    await press('[data-ai-check]')
    act(() => root.unmount())
    root = createRoot(host)
    await box.open(id)
    if (document.querySelector('[data-action="ai-price"]')) await press('[data-action="ai-price"]')
    await press('[data-action="ai-restore"]')
    if (document.querySelector('[data-action="ai-use"]')) await press('[data-action="ai-use"]')
    await press(box.approve)
    expect(await outbound(id)).toEqual([])
    sessionStorage.clear()
  }, 60_000)
})

describe.each(boxes)('$name after a delivery that failed', (box) => {
  const replies = (id: string) =>
    sql<{ status: string; body: string }>(
      `SELECT status, body_text AS body FROM outbound_message WHERE inquiry_id = $1::uuid AND kind = 'REPLY' ORDER BY created_at, id`,
      [id],
    )
  const failFirst = async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    providerStatus = 422
    const id = await seed()
    await box.open(id)
    await type(box.body, 'First try')
    await press(box.approve)
    expect((await replies(id)).map((r) => r.status)).toEqual(['FAILED'])
    providerStatus = 200
    return id
  }

  it('sends the same text again, once', async () => {
    const id = await failFirst()
    await press(box.approve)
    if (document.querySelector(box.approve)) await press(box.approve)
    expect(await replies(id)).toEqual([
      { status: 'FAILED', body: 'First try' },
      { status: 'SENT', body: 'First try' },
    ])
  }, 60_000)

  it('sends the edited text', async () => {
    const id = await failFirst()
    if (!document.querySelector(box.body)) await press('[data-studio-action="edit-draft"]')
    await type(box.body, 'Second try')
    await press(box.approve)
    expect((await replies(id)).map((r) => [r.status, r.body])).toEqual([
      ['FAILED', 'First try'],
      ['SENT', 'Second try'],
    ])
  }, 60_000)
})

describe('the send route and the mark of the reply on screen', () => {
  const post = async (id: string, seen?: string) => {
    const [draft] = await sql<{ id: string }>('SELECT id FROM reply_draft WHERE inquiry_id = $1::uuid', [id])
    const request = new Request('https://admin.test/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(seen ? { [REPLY_SEEN_HEADER]: seen } : {}) },
      body: JSON.stringify({ draftId: draft?.id, idempotencyKey: `b35-mark-${id.slice(-12)}` }),
    })
    request.headers.set('origin', 'https://admin.test')
    const res = await send(request, { params: Promise.resolve({ inquiryId: id }) })
    return { http: res.status, ...((await res.json()) as { reason?: string }) }
  }

  it('answers 409 draft_changed for a stale mark and sends nothing', async () => {
    const id = await seed()
    expect(await post(id, replyMark({ subject: 'Saved subject', body: 'Text as I saw it' }))).toMatchObject({ http: 409, reason: 'draft_changed' })
    expect(await outbound(id)).toEqual([])
  })

  it('sends for the current mark, and for a caller without one', async () => {
    const marked = await seed()
    expect((await post(marked, replyMark({ subject: 'Saved subject', body: 'Saved text' }))).http).toBe(200)
    const unmarked = await seed()
    expect((await post(unmarked)).http).toBe(200)
  })
})

describe.each(boxes)('$name when another reply went to the buyer meanwhile', (box) => {
  it('sends nothing, shows that reply, and sends on the next press', async () => {
    const id = await seed()
    await box.open(id)
    await type(box.body, 'My typed text')
    const [draft] = await sql<{ id: string }>(
      `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, subject, body, created_by)
       VALUES ($1, $2, 'USER', 'DETAILED', 'en', 'S', 'A colleague answered already', $3) RETURNING id::text AS id`,
      [boss.tenantId, id, boss.userId],
    )
    await sql(
      `INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email, subject, body_text,
              idempotency_key, approved_by, approved_at)
       VALUES ($1, $2, $3, 'REPLY', 'a@b.test', 'A', 'jonas@buyer.example.test', 'S', 'A colleague answered already', $4, $5, now())`,
      [boss.tenantId, id, draft?.id, `b34-other-${crypto.randomUUID()}`, boss.userId],
    )
    await press(box.approve)
    expect((await outbound(id)).map((m) => m.body)).toEqual(['A colleague answered already'])
    expect(document.body.textContent).toContain('a newer reply has gone to the buyer')
    expect(document.body.textContent).toContain('A colleague answered already')
    await press(box.approve)
    expect((await outbound(id)).map((m) => m.body).sort()).toEqual(['A colleague answered already', 'My typed text'])
  }, 60_000)
})

it('the inbox drawer lets own text without a price go out from a box started on the template', async () => {
  const id = await seed()
  await sql('DELETE FROM reply_draft WHERE inquiry_id = $1::uuid', [id])
  await boxes[1]?.open(id)
  expect(value('[data-inquiry-draft-field="body"]')).toContain('[TBD]')
  await type('[data-inquiry-draft-field="body"]', 'Thank you, we will call you tomorrow.')
  await press('[data-inquiry-studio-action="approve-send"]')
  expect((await outbound(id)).map((m) => m.body)).toEqual(['Thank you, we will call you tomorrow.'])
}, 60_000)

it('the studio does not show its send button as off while own text is in the box', async () => {
  const id = await seed()
  await sql('DELETE FROM reply_draft WHERE inquiry_id = $1::uuid', [id])
  await boxes[2]?.open(id)
  await type('[data-draft-body="true"]', 'My own text')
  const approve = document.querySelector('[data-studio-action="approve-send"]')
  expect(approve?.getAttribute('aria-disabled')).toBeNull()
}, 60_000)

it('the inbox drawer asks a sales member to claim an unclaimed inquiry, and writes after the claim', async () => {
  const id = await seed()
  await act(async () =>
    root.render(
      h(SalesInquiriesDesktop, {
        locale: 'en',
        liveEnabled: true,
        claimFirst: true,
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        items: [
          {
            id,
            company: 'Jonas',
            buyerName: 'Jonas',
            channel: 'WEB_FORM',
            status: 'processing',
            mine: false,
            summary: 'Hello',
            receivedLabel: 'now',
          },
        ],
      } as never),
    ),
  )
  await press('[data-action="open-inquiry-studio"]')
  expect(document.querySelector('[data-claim-first]')?.textContent).toContain('Claim it first')
  for (const gone of ['[data-ai-price]', '[data-action="ai-price"]', '[data-inquiry-studio-action="approve-send"]'])
    expect(document.querySelector(gone), gone).toBeNull()
  expect(document.querySelector('[data-inquiry-studio-action="claim"]')).not.toBeNull()
}, 60_000)
