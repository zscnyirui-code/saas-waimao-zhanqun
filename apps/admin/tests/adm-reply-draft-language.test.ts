// @vitest-environment happy-dom
// The inbox drawer saves a reply draft with the language of the text, not always "en".
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'

const ID = '11111111-1111-4111-8111-111111111178'
const row = {
  id: ID,
  status: 'processing' as const,
  mine: true,
  buyerName: '王伟',
  company: '—',
  country: 'CN',
  summary: '询价',
  receivedLabel: '2026-12-15 09:30',
  channel: 'FORM',
  email: 'wang@buyer.example',
  phone: '—',
  source: 'FORM',
  history: '—',
  owner: '—',
}

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))

describe('reply draft language in the inbox drawer', () => {
  it.each([
    ['您好，报价随后发送。', 'zh-CN'],
    ['Thank you, we will send the quote for your lights.', 'en'],
  ])('saves %s as %s', async (body, language) => {
    const saved: { language?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          saved.push(JSON.parse(String(init.body)))
          return new Response('{}', { status: 409 })
        }
        if (url === `/api/merchant/inquiries/${ID}`) {
          const draft = { id: ID, status: 'DRAFT', language, subject: 'Re', body, translation: null, pendingFields: [] }
          return Response.json({ inquiry: { message: '询价', buyerName: '王伟' }, draft, outboundMessages: [] })
        }
        return new Response('{}', { status: 404 })
      }),
    )
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () =>
      root?.render(
        h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation', items: [row], liveEnabled: true }),
      ),
    )
    await click('[data-action="open-inquiry-studio"]')
    await flush()
    await click('[data-inquiry-studio-action="save-draft"]')
    await flush()
    expect(saved.map((s) => s.language)).toEqual([language])
  })
})
