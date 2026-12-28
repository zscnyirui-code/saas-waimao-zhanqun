// @vitest-environment happy-dom
// The AI draft fills an empty reply box and asks before it replaces anything the member typed; it never saves or sends.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

const ID = '11111111-1111-4111-8111-111111111101'
const detail = {
  inquiry: {
    id: ID,
    buyerName: 'Anna',
    buyerCompany: null,
    buyerCountry: 'DE',
    buyerEmail: 'anna@buyer.example',
    buyerPhone: null,
    channel: 'WEB_FORM',
    status: 'IN_PROGRESS',
    assigneeId: null,
    message: 'Hello',
    receivedAtIso: '2026-12-14T08:15:00.000Z',
    piiRedacted: false,
  },
  draft: null,
  outboundMessages: [],
}
const draft = {
  subject: 'AI subject',
  body: 'AI body',
  translation: '',
  translationLocale: 'en',
  pendingFields: [{ key: 'ai_check', kind: 'OTHER', label: 'x' }],
  removed: [],
}

describe('AI draft in the reply box', () => {
  let root: Root
  let host: HTMLDivElement
  const calls: string[] = []
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  const body = () => host.querySelector<HTMLTextAreaElement>('#m-reply-body')
  const press = (action: string) =>
    act(async () => {
      host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.click()
    })

  it('fills the empty box, then offers instead of overwriting', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/ai-draft')) return Response.json({ status: 'ok', draft, charge: { amountMicros: 2600, currency: 'USD' } })
      if (url.includes(`/inquiries/${ID}`)) return Response.json(detail)
      return Response.json({ templates: [] })
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const ai = { state: 'ready' as const, upTo: { amountMicros: '5000', currency: 'USD' }, price: null }
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: ID, locale: 'en', ai })))
    expect(host.textContent).toContain('Up to USD 0.0050 per request')

    await press('ai-run')
    expect(body()?.value).toBe('AI body')
    expect(host.querySelector('[data-ai-offer]')).toBeNull()
    const send = () => host.querySelector<HTMLButtonElement>('[data-action="send-reply"]')
    expect(send()?.disabled).toBe(true)
    await act(async () => host.querySelector<HTMLInputElement>('[data-ai-check]')?.click())
    expect(send()?.disabled).toBe(false)

    await press('ai-run')
    expect(host.querySelector('[data-ai-offer]')).not.toBeNull()
    await press('ai-keep')
    expect(host.querySelector('[data-ai-offer]')).toBeNull()
    expect(body()?.value).toBe('AI body')
    expect(calls.filter((c) => c.startsWith('PUT') || c.includes('reply-send'))).toEqual([])
  })
})
