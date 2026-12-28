// @vitest-environment happy-dom
// D3-10: the reply-send route refuses a listed address (adm-inquiry-refused-address-route.test.ts). The three send buttons
// (reply studio, /inquiries, /inquiries/[id]) say why and keep the draft.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const CASES = [
  ['HARD_BOUNCE', 'suppressed:hard_bounce', /permanent bounce/i],
  ['COMPLAINT', 'suppressed:complaint', /reported this mail as spam/i],
  ['MANUAL', 'suppressed:manual', /do-not-send list/i],
] as const
const INQ = '45000000-0000-4000-8000-000000000001'
const DRAFT = '45000000-0000-4000-8000-000000000002'
const draft = { id: DRAFT, status: 'DRAFT', tone: 'DETAILED', language: 'en', subject: 'Re: pumps', body: 'Hello kept', translation: null, pendingFields: [] }
const detail = {
  inquiry: {
    id: INQ,
    buyerName: 'Anna',
    buyerEmail: 'a@x.example',
    channel: 'MANUAL',
    status: 'IN_PROGRESS',
    assigneeId: null,
    message: 'hi',
    receivedAtIso: '2026-12-14T08:15:00.000Z',
  },
  draft,
  outboundMessages: [],
}
const row = {
  id: INQ,
  status: 'processing' as const,
  mine: true,
  buyerName: 'Anna',
  company: 'C',
  country: 'DE',
  summary: 's',
  receivedLabel: '2026-12-15 09:30',
  channel: 'FORM',
  email: 'a@x.example',
  phone: '-',
  source: 'FORM',
  history: '-',
  owner: '-',
}

describe('what each send button says', () => {
  let root: Root | null = null
  afterEach(async () => {
    await act(async () => root?.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  async function mount(reason: string, node: ReactNode) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/reply-draft')) return Response.json({ draft: { ...draft, ...JSON.parse(String(init?.body)) } })
        if (String(url).endsWith('/reply-send')) return Response.json({ code: 'conflict', error: 'conflict', reason }, { status: 409 })
        if ((init?.method ?? 'GET') === 'GET' && String(url).endsWith(INQ)) return Response.json(detail)
        return new Response('{}', { status: 404 })
      }),
    )
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(node))
  }
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())
  const bodyField = () => [...document.querySelectorAll('textarea')].some((el) => el.value === 'Hello kept')

  it.each(CASES)('%s in the reply studio', async (_entry, reason, words) => {
    await mount(
      reason,
      h(InquiryStudioWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          actorRole: 'admin',
          initialSelectedInquiryId: INQ,
          inquiries: [{ id: INQ, status: 'IN_PROGRESS', isMine: true, message: 'hi', draft, deliveries: [], events: [] }],
        },
      }),
    )
    await click('[data-studio-action="approve-send"]')
    const card = document.querySelector('[data-inq-state-card="send_failed_retry"]')
    expect(card?.textContent).toMatch(words)
    expect(card?.textContent).not.toContain('conflict')
    expect(card?.querySelector('button')).toBeNull()
    expect(document.body.textContent).toContain('Hello kept')
  })

  it.each(CASES)('%s on /inquiries', async (_entry, reason, words) => {
    await mount(
      reason,
      h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items: [row], liveEnabled: true }),
    )
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-studio-action="approve-send"]')
    const alert = document.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(words)
    // the sentence is not said twice
    expect(alert.match(new RegExp(words, 'gi'))).toHaveLength(1)
    expect(bodyField()).toBe(true)
  })

  it.each(CASES)('%s on /inquiries/[id]', async (_entry, reason, words) => {
    await mount(reason, h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en' }))
    await click('[data-action="send-reply"]')
    expect(document.querySelector('[data-reply-error="true"]')?.textContent).toMatch(words)
    expect(bodyField()).toBe(true)
  })
})
