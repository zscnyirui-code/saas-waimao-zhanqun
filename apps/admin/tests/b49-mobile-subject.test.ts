// @vitest-environment happy-dom
// Batch 49: the phone reply starts with a subject, so the first send is not refused for an empty one.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.mock('@/app/inquiries/studio/template-picker', async (actual) => ({
  ...(await actual<object>()),
  TemplatePicker: ({ onInsert }: { onInsert: (subject: string, body: string) => void }) =>
    h('button', { type: 'button', 'data-template': '', onClick: () => onInsert('Template subject', 'Template body') }),
}))

const detail = (subject: string | null, draft: Record<string, unknown> | null = null) => ({
  inquiry: {
    id: '11111111-1111-4111-8111-111111111111',
    buyerName: 'Anna Schmidt',
    buyerCompany: null,
    buyerCountry: 'DE',
    buyerEmail: 'anna@buyer.example',
    buyerPhone: null,
    channel: 'EMAIL',
    status: 'NEW',
    assigneeId: null,
    message: 'Please quote 1000 pcs.',
    subject,
    receivedAtIso: '2026-12-29T14:10:00.000Z',
    piiRedacted: false,
  },
  draft,
  outboundMessages: [],
})

afterEach(() => vi.unstubAllGlobals())

describe('batch 49: the subject of a reply on the phone', () => {
  it.each([
    ['Flood lights YX-FL50', null, 'Re: Flood lights YX-FL50'],
    ['RE: your offer', null, 'RE: your offer'],
    [null, null, 'Re: Your inquiry'],
    ['Flood lights', { id: 'd1', status: 'SENT', tone: null, language: 'en', subject: 'Sent', body: 'Hi', pendingFields: [] }, 'Re: Flood lights'],
    ['Flood lights', { id: 'd1', status: 'DRAFT', tone: null, language: 'en', subject: null, body: 'Hi', pendingFields: [] }, 'Re: Flood lights'],
    ['Flood lights', { id: 'd1', status: 'DRAFT', tone: null, language: 'en', subject: 'Our offer', body: 'Hi', pendingFields: [] }, 'Our offer'],
  ])('%s with draft %j starts as %s and can be changed', async (subject, draft, shown) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(detail(subject, draft))),
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: '11111111-1111-4111-8111-111111111111', locale: 'en' })))
    const field = container.querySelector<HTMLInputElement>('#m-reply-subject')
    expect(field?.value).toBe(shown)
    expect(field?.readOnly).toBe(false)
    await act(async () => root.unmount())
    container.remove()
  })
})

describe("batch 49: the starting subject is not the member's own text", () => {
  const open = async (fetcher: (url: string, init?: RequestInit) => Promise<Response>) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchMock = vi.fn(fetcher)
    vi.stubGlobal('fetch', fetchMock)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: '11111111-1111-4111-8111-111111111111', locale: 'en' })))
    const get = <T extends HTMLElement>(q: string) => container.querySelector<T>(q) as T
    const click = (q: string) => act(async () => get(q).click())
    const type = (value: string) =>
      act(async () => {
        const field = get<HTMLInputElement>('#m-reply-subject')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const done = async () => {
      await act(async () => root.unmount())
      container.remove()
    }
    return { fetchMock, get, click, type, done, subject: () => get<HTMLInputElement>('#m-reply-subject').value }
  }
  const plain = async () => Response.json(detail('Flood lights'))

  it('gives way to the subject of a template, which a typed subject does not', async () => {
    const seeded = await open(plain)
    await seeded.click('button[data-template]')
    expect(seeded.subject()).toBe('Template subject')
    await seeded.done()
    const typed = await open(plain)
    await typed.type('My own subject')
    await typed.click('button[data-template]')
    expect(typed.subject()).toBe('My own subject')
    await typed.done()
  })

  it('lets a draft be written without asking, while a typed subject is asked about', async () => {
    const written = (init?: RequestInit) => init?.method === 'PUT'
    const seeded = await open(plain)
    await seeded.click('button[data-action="generate-draft"]')
    expect(seeded.fetchMock.mock.calls.some(([, init]) => written(init))).toBe(true)
    await seeded.done()
    const typed = await open(plain)
    await typed.type('My own subject')
    await typed.click('button[data-action="generate-draft"]')
    expect(typed.fetchMock.mock.calls.some(([, init]) => written(init))).toBe(false)
    await typed.done()
  })

  it('stays when the written draft brings no subject', async () => {
    const reply = await open(async (_url, init) =>
      init?.method === 'PUT'
        ? Response.json({ draft: { id: 'd2', status: 'DRAFT', subject: null, body: 'Template', translation: null, pendingFields: [] } })
        : plain(),
    )
    await reply.click('button[data-action="generate-draft"]')
    expect(reply.subject()).toBe('Re: Flood lights')
    await reply.done()
  })
})
