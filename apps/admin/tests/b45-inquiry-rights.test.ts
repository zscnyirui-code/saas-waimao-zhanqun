// @vitest-environment happy-dom
// Batch 45 walk: an assigned inquiry offers no claim and names its holder; a member whose rights were lowered is told so.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const id = '45000000-0000-4000-8000-000000000045'
const RIGHTS = /role or rights have changed.*reload/is

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
async function mount(view: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(view))
  await settle()
}
const press = async (selector: string) => {
  const button = document.body.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).not.toBeNull()
  await act(async () => button?.click())
  await settle()
}
const type = async (selector: string, value: string) => {
  const el = document.body.querySelector<HTMLTextAreaElement>(selector)
  expect(el, selector).not.toBeNull()
  if (!el) return
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const desktop = (row: Partial<DesktopInquiryRow> & { assigneeName?: string }) =>
  h(SalesInquiriesDesktop, {
    locale: 'en',
    escalationHref: '/inquiries/escalation',
    escalationLabel: 'Escalations',
    items: [
      {
        id,
        buyerName: 'Clara',
        company: 'Rheinwerk',
        country: 'DE',
        summary: 'quote please',
        status: 'new',
        mine: false,
        assigned: false,
        receivedLabel: '2026-12-15 09:30',
        channel: 'WEB_FORM',
        email: 'clara@rheinwerk.example',
        phone: '',
        source: 'WEB_FORM',
        history: '',
        owner: 'Unassigned',
        ...row,
      } as DesktopInquiryRow,
    ],
    liveEnabled: true,
  })

const detail = (assigneeId: string | null) => ({
  inquiry: {
    id,
    buyerName: 'Clara',
    status: 'NEW',
    channel: 'WEB_FORM',
    message: 'quote please',
    receivedAtIso: '2026-12-15T09:30:00.000Z',
    assigneeId,
    assigneeName: assigneeId ? 'Ben Lim' : null,
  },
  draft: null,
  outboundMessages: [],
})
const refused = (assigneeId: string | null = null) =>
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) =>
    init?.method && init.method !== 'GET' ? Response.json({ code: 'forbidden' }, { status: 403 }) : Response.json(detail(assigneeId)),
  )

describe('an inquiry that is already assigned', () => {
  it.each([
    [{ mine: true, assigned: true }, 'Assigned to you'],
    [{ assigned: true, assigneeName: 'Ben Lim' }, 'Assigned to Ben Lim'],
    [{ assigned: true }, 'Assigned to a colleague'],
  ])('desktop %o: no claim, the holder is shown', async (row, holder) => {
    await mount(desktop(row))
    expect(document.querySelector('[data-action="claim-inquiry"]')).toBeNull()
    expect(document.querySelector('[data-claim-holder]')?.textContent).toContain(holder)
  })

  it('phone: an owner is offered no claim of a colleague’s inquiry', async () => {
    refused('ben')
    await mount(h(MobileInquiryDetail, { inquiryId: id, locale: 'en', currentUserId: 'me' }))
    await press('[data-action="open-actions-sheet"]')
    expect(document.querySelector('[data-action="assign-self"], [data-action="claim-inline"]')).toBeNull()
    expect(document.body.textContent).toContain('Ben Lim')
  })
})

describe('rights lowered while the page was open', () => {
  it('desktop: a refused claim says so next to the button', async () => {
    refused()
    await mount(desktop({}))
    await press('[data-action="claim-inquiry"]')
    expect(document.querySelector('[data-claim-refused]')?.textContent).toMatch(RIGHTS)
  })

  it('desktop: a refused reply save says so, not only that it could not be saved', async () => {
    refused()
    await mount(desktop({ mine: true, assigned: true }))
    await press('[data-action="open-inquiry-studio"]')
    await type('[role="dialog"] textarea, dialog textarea', 'Dear Clara')
    await press('[data-inquiry-studio-action="save-draft"]')
    expect(document.body.textContent).toMatch(RIGHTS)
  })

  it('phone: a refused claim says so', async () => {
    refused()
    await mount(h(MobileInquiryDetail, { inquiryId: id, locale: 'en', claimFirst: true, currentUserId: 'me' }))
    await press('[data-action="claim-inline"]')
    expect(document.body.textContent).toMatch(RIGHTS)
  })

  it('phone: a refused reply save says so', async () => {
    refused('me')
    await mount(h(MobileInquiryDetail, { inquiryId: id, locale: 'en', currentUserId: 'me' }))
    await type('input[name="subject"]', 'Your quote')
    await type('textarea[name="body"], textarea', 'Dear Clara')
    await press('[data-action="save-draft"]')
    expect(document.body.textContent).toMatch(RIGHTS)
  })

  it('studio: a refused claim says so', async () => {
    refused()
    await mount(
      h(InquiryStudioWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          actorRole: 'sales',
          channelConfigured: true,
          initialSelectedInquiryId: id,
          inquiries: [{ id, status: 'NEW', isMine: false, buyerName: 'Clara' }],
        },
      } as never),
    )
    await press('[data-studio-action="claim"]')
    expect(document.body.textContent).toMatch(RIGHTS)
  })
})
