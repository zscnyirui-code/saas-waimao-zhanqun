// @vitest-environment happy-dom
// D3-04: "copy, or open it in the merchant's own mail client", on the desktop reply studio and the mobile inquiry page.
// Both ways out are offered for a finished draft, carry the text the member sees, and are recorded once.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const INQUIRY = '45000000-0000-4000-8000-000000000001'
const DRAFT = '45000000-0000-4000-8000-000000000002'
const SUBJECT = 'Re: pumps & valves'
const BODY = 'Dear Anna,\nUnit price: USD 18.50 + freight.'

let host: HTMLDivElement
let root: Root
let pending: { key: string; kind: string; label: string }[] = []
const handoffs: unknown[] = []
const writeText = vi.fn(async (_text: string) => {})

const person = {
  id: INQUIRY,
  buyerName: 'Anna Keller',
  buyerCompany: 'Keller GmbH',
  buyerCountry: 'DE',
  buyerEmail: 'anna@keller.example',
  buyerPhone: null,
  channel: 'WEB_FORM',
  status: 'IN_PROGRESS',
  assigneeId: 'me',
  isMine: true,
  message: 'Need 500 pumps',
  messagePreview: 'Need 500 pumps',
  receivedAtIso: '2026-12-14T08:15:00.000Z',
  piiRedacted: false,
}
const draft = () => ({
  id: DRAFT,
  status: 'DRAFT',
  tone: 'DETAILED',
  language: 'en',
  subject: SUBJECT,
  body: BODY,
  translation: null,
  translationLocale: null,
  pendingFields: pending,
  sentVia: null,
  sentAtIso: null,
})

beforeEach(() => {
  pending = []
  handoffs.length = 0
  writeText.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/reply-handoff')) {
      const body = JSON.parse(String(init?.body)) as { via: string }
      handoffs.push({ url, method: init?.method, ...body })
      return Response.json({ draft: { id: DRAFT, status: 'SENT', sentVia: body.via } })
    }
    if (url.endsWith('/reply-draft')) return Response.json({ draft: draft() })
    if (url === `/api/merchant/inquiries/${INQUIRY}`) return Response.json({ inquiry: person, draft: draft(), outboundMessages: [] })
    if (url === '/api/merchant/inquiries') return Response.json({ items: [person] })
    return Response.json({ code: 'not_found' }, { status: 404 })
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
async function click(selector: string) {
  const element = document.body.querySelector<HTMLElement>(selector)
  expect(element, selector).not.toBeNull()
  // the test page must not follow a mailto: link
  element?.addEventListener('click', (event) => element.tagName === 'A' && event.preventDefault())
  await act(async () => element?.click())
  await settle()
}

async function openDesktop() {
  await act(async () =>
    root.render(h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalations', liveEnabled: true })),
  )
  await click('[data-action="load-inquiry-inbox"]')
  await click('[data-action="open-inquiry-studio"]')
}
async function openMobile() {
  await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: INQUIRY, locale: 'en' })))
  await settle()
}

const COPY = '[data-reply-own-mail="copy"]'
const MAIL_APP = 'a[data-reply-own-mail="mailto"]'

describe.each([
  ['desktop studio', openDesktop],
  ['mobile inquiry page', openMobile],
] as const)('D3-04 on the %s', (_name, open) => {
  it('copies the reply and records it as sent by copy', async () => {
    await open()
    expect(document.body.innerHTML).toContain('USD 18.50 + freight')
    await click(COPY)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain(BODY)
    expect(handoffs).toEqual([{ url: `/api/merchant/inquiries/${INQUIRY}/reply-handoff`, method: 'POST', draftId: DRAFT, via: 'COPY' }])
  })

  it('opens the reply in the mail app with recipient, subject and text filled in', async () => {
    await open()
    const href = document.body.querySelector(MAIL_APP)?.getAttribute('href') ?? ''
    const [address, query = ''] = href.replace('mailto:', '').split('?')
    expect(decodeURIComponent(address ?? '')).toBe('anna@keller.example')
    // mail apps show "+" literally, so a space must be %20 and a plus must be %2B
    expect(query).not.toContain('+')
    const fields = Object.fromEntries(query.split('&').map((pair) => pair.split('=').map(decodeURIComponent)))
    expect({ ...fields, body: fields.body?.replaceAll('\r\n', '\n') }).toEqual({ subject: SUBJECT, body: BODY })
    await click(MAIL_APP)
    expect(handoffs).toEqual([{ url: `/api/merchant/inquiries/${INQUIRY}/reply-handoff`, method: 'POST', draftId: DRAFT, via: 'MAILTO' }])
  })

  it('offers neither while a commercial field is open', async () => {
    await open()
    expect(document.body.querySelector(COPY)).not.toBeNull()
    await act(async () => root.unmount())
    root = createRoot(host)
    pending = [{ key: 'price', kind: 'PRICE', label: 'Unit price' }]
    await open()
    expect(document.body.innerHTML).toContain('Unit price')
    expect(document.body.querySelector(`${COPY}:not([disabled])`)).toBeNull()
    expect(document.body.querySelector(`${MAIL_APP}[href]`)).toBeNull()
  })
})
