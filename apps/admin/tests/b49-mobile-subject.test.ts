// @vitest-environment happy-dom
// Batch 49: the phone reply starts with a subject, so the first send is not refused for an empty one.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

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
    ['Flood lights', { id: 'd1', status: 'SENT', tone: null, language: 'en', subject: 'Sent', body: 'Hi', pendingFields: [] }, ''],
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
