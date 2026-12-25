// @vitest-environment happy-dom
// D2-09 / D3: "Approve & send" mails the reply the member sees on screen. Editing the text, or confirming the pending
// commitments, without pressing "Save draft" first must not mail the older saved text. Real pages, route handlers and database.
import { randomUUID } from 'node:crypto'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as sendReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { GET as readInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'https://admin.neutral-host.test'
const SAVED = 'Saved text: we can ship 500 lamps.'
const EDITED = 'Edited text: we can ship 800 lamps.'
const PENDING = [{ key: 'unit_price', kind: 'PRICE', label: 'Unit price' }]

type Surface = 'studio' | 'desktop' | 'mobile'
const SURFACES: readonly Surface[] = ['studio', 'desktop', 'mobile']
const BODY: Record<Surface, string> = {
  studio: 'textarea[data-draft-body="true"]',
  desktop: 'textarea[data-inquiry-draft-field="body"]',
  mobile: 'textarea[name="body"]',
}
const SEND: Record<Surface, string> = {
  studio: '[data-studio-action="approve-send"]',
  desktop: '[data-inquiry-studio-action="approve-send"]',
  mobile: '[data-action="send-reply"]',
}

describe('the reply on screen is the reply that is mailed', () => {
  let tdb: TestDb
  let owner: Session
  let viewer: Session
  let outsider: Session
  let root: Root | null = null
  let refuseSaving = false

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function member(slug: string, role: string, tenantId?: string): Promise<Session> {
    let tenant = tenantId
    if (!tenant) {
      const [row] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      tenant = row?.id ?? ''
    }
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [
      `${role.toLowerCase()}@${slug}.test`,
    ])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user?.id, role])
    return { tenantId: tenant, userId: user?.id ?? '' }
  }

  /** An inquiry of the owner with a saved reply. */
  async function inquiry(pending: readonly unknown[] = []) {
    const id = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, assignee_id)
       VALUES ($1, $2, 'MANUAL', 'Elena', 'elena@lumen-trade.example', 'Need lamps', $3)`,
      [id, owner.tenantId, owner.userId],
    )
    ctx.session = owner
    const res = await fetch(`/api/merchant/inquiries/${id}/reply-draft`, {
      method: 'PUT',
      body: JSON.stringify({ language: 'en', tone: 'DETAILED', subject: 'Re: lamps', body: SAVED, pendingFields: pending }),
    })
    expect(res.status).toBe(200)
    const { draft } = (await res.json()) as { draft: { id: string } }
    return { id, draftId: draft.id }
  }

  const mailed = async (id: string) =>
    (await sql<{ body_text: string }>('SELECT body_text FROM outbound_message WHERE inquiry_id = $1 ORDER BY created_at', [id])).map((r) => r.body_text)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', '')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await member('reply-a', 'OWNER')
    viewer = await member('reply-a', 'VIEWER', owner.tenantId)
    outsider = await member('reply-b', 'OWNER')
    // the pages' requests go to the real route handlers
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const [, , , , inquiryId = '', action = ''] = input.split('/')
      const request = {
        url: `${ORIGIN}${input}`,
        method: init?.method ?? 'GET',
        headers: new Headers({ origin: ORIGIN, 'content-type': 'application/json' }),
        body: new Response(String(init?.body ?? '')).body,
      } as unknown as Request
      const context = { params: Promise.resolve({ inquiryId }) }
      if (action === 'reply-draft') return refuseSaving ? Response.json({ code: 'internal' }, { status: 500 }) : saveDraft(request, context)
      if (action === 'reply-send') return sendReply(request, context)
      if (action === '') return readInquiry(request, context)
      return Response.json({}, { status: 404 })
    })
  }, 120_000)

  afterEach(async () => {
    refuseSaving = false
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const el = <T extends HTMLElement>(selector: string) => {
    const found = document.querySelector<T>(selector)
    if (!found) throw new Error(`not on the page: ${selector}`)
    return found
  }
  const click = (selector: string) => act(async () => el(selector).click())
  const settle = (check: () => void | Promise<void>) =>
    vi.waitFor(
      async () => {
        await act(async () => {})
        await check()
      },
      { timeout: 5000 },
    )

  /** Opens the reply editor of one page with the saved reply in it. */
  async function open(surface: Surface, id: string, draftId: string, pendingFields: readonly unknown[] = []) {
    const row = {
      id,
      buyerName: 'Elena',
      company: 'Lumen',
      country: 'SE',
      summary: 'Need lamps',
      status: 'processing' as const,
      mine: true,
      receivedLabel: '2026-12-20 09:30',
      channel: 'MANUAL',
      email: 'elena@lumen-trade.example',
      phone: '',
      source: 'MANUAL',
      history: '',
      owner: '',
    }
    const pages: Record<Surface, () => ReactElement> = {
      studio: () =>
        h(InquiryStudioWorkbench, {
          locale: 'en',
          autoFetch: false,
          initialSnapshot: {
            actorRole: 'owner',
            initialSelectedInquiryId: id,
            inquiries: [
              {
                id,
                buyerName: 'Elena',
                channel: 'MANUAL',
                status: 'IN_PROGRESS',
                isMine: true,
                message: 'Need lamps',
                receivedAtIso: '2026-12-20T09:30:00Z',
                draft: { id: draftId, status: 'DRAFT', tone: 'DETAILED', language: 'en', subject: 'Re: lamps', body: SAVED, pendingFields },
              },
            ],
          } as never,
        }),
      desktop: () =>
        h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items: [row], liveEnabled: true }),
      mobile: () => h(MobileInquiryDetail, { inquiryId: id, locale: 'en' }),
    }
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root?.render(pages[surface]()))
    if (surface === 'studio') await click('[data-studio-action="edit-draft"]')
    if (surface === 'desktop') await click('[data-action="open-inquiry-studio"]')
    await settle(() => expect(el<HTMLTextAreaElement>(BODY[surface]).value).toBe(SAVED))
  }

  async function type(surface: Surface, text: string) {
    await act(async () => {
      const field = el<HTMLTextAreaElement>(BODY[surface])
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(el<HTMLTextAreaElement>(BODY[surface]).value).toBe(text)
  }

  it.each(SURFACES)('%s: mails the edited text, once, although "Save draft" was not pressed', async (surface) => {
    const { id, draftId } = await inquiry()
    await open(surface, id, draftId)
    await type(surface, EDITED)
    await act(async () => {
      el(SEND[surface]).click()
      el(SEND[surface]).click()
    })
    await settle(async () => expect(await mailed(id)).toHaveLength(1))
    expect(await mailed(id)).toEqual([EDITED])
  })

  it.each(SURFACES)('%s: mails nothing when the edited text could not be saved', async (surface) => {
    const { id, draftId } = await inquiry()
    await open(surface, id, draftId)
    await type(surface, EDITED)
    refuseSaving = true
    await click(SEND[surface])
    await settle(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
    expect(await mailed(id)).toEqual([])
    expect(el<HTMLTextAreaElement>(BODY[surface]).value).toBe(EDITED)
  })

  it.each([
    ['studio', '[data-studio-action="confirm-pending-commitments"]'],
    ['desktop', '[data-inquiry-studio-action="clear-pending-fields"]'],
  ] as const)('%s: a reply whose pending commitments were just confirmed can be sent', async (surface, confirm) => {
    const { id, draftId } = await inquiry(PENDING)
    await open(surface, id, draftId, PENDING)
    await click(confirm)
    await click(SEND[surface])
    await settle(async () => expect(await mailed(id)).toEqual([SAVED]))
  })

  it('keeps other workspaces and read-only members from changing or sending the reply', async () => {
    const { id, draftId } = await inquiry()
    const attempt = async (who: Session) => {
      ctx.session = who
      const save = await fetch(`/api/merchant/inquiries/${id}/reply-draft`, {
        method: 'PUT',
        body: JSON.stringify({ language: 'en', subject: 'x', body: 'x', pendingFields: [] }),
      })
      const send = await fetch(`/api/merchant/inquiries/${id}/reply-send`, {
        method: 'POST',
        body: JSON.stringify({ draftId, idempotencyKey: `attempt-${randomUUID()}` }),
      })
      return [save.status, send.status]
    }
    expect(await attempt(outsider)).toEqual([404, 404])
    expect(await attempt(viewer)).toEqual([403, 403])
    expect(await mailed(id)).toEqual([])
    expect(await sql('SELECT body FROM reply_draft WHERE inquiry_id = $1', [id])).toEqual([{ body: SAVED }])
  })
})
