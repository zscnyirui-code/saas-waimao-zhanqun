// @vitest-environment happy-dom
// The reply box on the inquiry page: one press saves what is on screen and sends it; a blocked send says why.

import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const INQ = '11111111-1111-4111-8111-111111111101'
const DRAFT = '22222222-2222-4222-8222-222222222201'
const draft = (body: string, pendingFields: unknown[] = []) => ({
  id: DRAFT,
  status: 'DRAFT',
  tone: 'DETAILED',
  language: 'en',
  subject: 'Re: Inquiry',
  body,
  translation: null,
  translationLocale: null,
  pendingFields,
})
const detail = (saved: unknown) => ({
  inquiry: {
    id: INQ,
    buyerName: 'Anna',
    buyerEmail: 'anna@example.test',
    channel: 'WEB_FORM',
    status: 'NEW',
    assigneeId: null,
    message: 'Quote',
    receivedAtIso: '2026-12-14T08:15:00.000Z',
    piiRedacted: false,
  },
  draft: saved,
  outboundMessages: [],
})

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const get = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector) as T
async function type(selector: string, value: string) {
  const el = get<HTMLTextAreaElement>(selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const calls = () => fetchMock.mock.calls.slice(1).map(([url, init]) => [String(url).split('/').at(-1), JSON.parse(String(init?.body))])
const answer = (url: unknown, init?: RequestInit) => {
  if (String(url).endsWith('/reply-draft')) return Response.json({ draft: draft(JSON.parse(String(init?.body)).body) })
  return Response.json({
    outboundMessage: { id: 'm1', status: 'SENT', deliveryEnvironment: 'LIVE', toEmail: 'anna@example.test' },
    draft: { id: DRAFT, status: 'SENT' },
  })
}

describe('b33 reply box', () => {
  it('saves a new or changed reply and then sends it with one press', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(detail(draft('Old text'))))
    fetchMock.mockImplementation(async (url, init) => answer(url, init))
    await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en' })))
    await type('#m-reply-body', 'New text')
    await act(async () => get('button[data-action="send-reply"]').click())
    expect(calls().map(([path]) => path)).toEqual(['reply-draft', 'reply-send'])
    expect(calls()[0]?.[1].body).toBe('New text')
    expect(calls()[1]?.[1].draftId).toBe(DRAFT)
  })

  it('says beside the button why it cannot send', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(detail(draft('Price: [TBD]', [{ key: 'unit_price', kind: 'PRICE', label: 'Unit Price' }]))))
    await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en' })))
    const send = get<HTMLButtonElement>('button[data-action="send-reply"]')
    expect(send.disabled).toBe(true)
    expect(document.getElementById(send.getAttribute('aria-describedby') ?? '')?.textContent).toContain('pending')
  })

  it('puts the server-written quote text in the box, after what was already there', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(detail(draft('Old text'))))
    fetchMock.mockImplementation(async (url, init) => answer(url, init))
    await act(async () =>
      root.render(h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en', prefill: { subject: 'Quotation Q-1', body: 'Our quotation Q-1 is ready.' } })),
    )
    expect(get<HTMLTextAreaElement>('#m-reply-body').value).toContain('Old text')
    expect(get<HTMLTextAreaElement>('#m-reply-body').value).toContain('Our quotation Q-1 is ready.')
    await act(async () => get('button[data-action="send-reply"]').click())
    expect(calls()[0]?.[1].body).toContain('Our quotation Q-1 is ready.')
  })
})
