// @vitest-environment happy-dom
// Phone: "Back to inquiries" on an inquiry returns to the list address it was opened from (status, search, page);
// an inquiry opened directly links to the plain list.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const INQ = '46000000-0000-4000-8000-000000000001'
const item = { id: INQ, status: 'QUOTED', channel: 'MANUAL', receivedAtIso: '2026-12-14T08:15:00.000Z', buyerName: 'Anna', messagePreview: 'hi' }

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root?.render(node))
}
const backHref = () => [...document.querySelectorAll('a')].find((a) => a.textContent?.includes('‹'))?.getAttribute('href')

describe('phone inquiry back link', () => {
  it('is the plain list on a direct visit, and the filtered list after opening from it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (String(url).includes(INQ) ? new Response('{}', { status: 404 }) : Response.json({ items: [item], total: 1, matched: 1 }))),
    )
    window.history.replaceState(null, '', `/inquiries/${INQ}`)
    await mount(h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en' }))
    expect(backHref()).toBe('/inquiries')

    window.history.replaceState(null, '', '/inquiries?status=QUOTED&q=anna')
    await mount(h(MobileInquiriesLive, { locale: 'en' }))
    const card = document.querySelector<HTMLAnchorElement>(`a[href="/inquiries/${INQ}"]`)
    card?.addEventListener('click', (event) => event.preventDefault())
    await act(async () => card?.click())

    window.history.replaceState(null, '', `/inquiries/${INQ}`)
    await mount(h(MobileInquiryDetail, { inquiryId: INQ, locale: 'en' }))
    expect(backHref()).toBe('/inquiries?status=QUOTED&q=anna')
  })
})
