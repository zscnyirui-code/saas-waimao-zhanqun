// @vitest-environment happy-dom
// Batch 43 browser walk: own colleagues are not headed "Buyer", our freight label speaks the document language,
// "Create quote" claims an unclaimed inquiry on the way, and one quote carries one reference.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeInquiryStudioItem } from '@/app/inquiries/studio/inquiry-studio-model'
import { freightLineLabel, toShortQuoteRef } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'
import { InquiryThread } from '@/components/inquiries/inquiry-thread'
import { readInquiryThreadInTx } from '@/server/inquiry-thread'

const answer = (id: string, from_email: string, sender_unverified = false) => ({
  id,
  from_email,
  subject: 's',
  body_text: 'hi',
  attachment_names: [],
  automatic: false,
  sender_unverified,
  copy_status: null,
  received_at: new Date('2026-12-01T00:00:00Z'),
})

describe('who wrote a mail in the thread', () => {
  it.each([
    ['en', 'Team member', 'Buyer'],
    ['zh-CN', '团队成员', '买家'],
  ])('%s: a checked mail from a member is headed as a team member, anything else as before', async (locale, member, buyer) => {
    const tx = {
      query: async (sql: string) => {
        if (sql.includes('FROM inbound_message'))
          return { rows: [answer('a-own', 'Amy@Us.example '), answer('b-forged', 'amy@us.example', true), answer('c-buyer', 'jo@list.example')] }
        if (sql.includes('FROM inquiry WHERE')) return { rows: [{ buyer_email: 'jo@list.example' }] }
        if (sql.includes('FROM membership')) return { rows: [{ email: 'amy@us.example' }] }
        return { rows: [] }
      },
    }
    for (const redacted of [false, true]) {
      const entries = await readInquiryThreadInTx(tx as never, { id: 'i', message: 'hello', receivedAt: new Date('2026-11-30T00:00:00Z') }, redacted)
      const box = document.createElement('div')
      box.innerHTML = renderToStaticMarkup(h(InquiryThread, { entries, locale }))
      expect([...box.querySelectorAll('li span')].map((s) => s.textContent)).toEqual([buyer, member, buyer, buyer])
    }
  })
})

describe('the freight line', () => {
  it('speaks the document language when the label is ours, and keeps what the merchant typed', () => {
    for (const ours of [null, 'Freight Charges', '运费金额', '運費金額']) {
      expect(freightLineLabel(ours, 'en')).toBe('Freight Charges')
      expect(freightLineLabel(ours, 'zh-CN')).toBe('运费金额')
      expect(freightLineLabel(ours, 'zh-TW')).toBe('運費金額')
    }
    expect(freightLineLabel('Sea freight', 'zh-CN')).toBe('Sea freight')
  })
})

describe('one reference for one unnumbered quote', () => {
  it('the inquiry studio names it as the editor does', () => {
    const id = '4a000000-0000-4000-8000-000000000099'
    expect(normalizeInquiryStudioItem({ id: 'x', linkedQuoteId: id } as never).linkedQuoteShortRef).toBe(toShortQuoteRef(id))
  })
})

describe('Create quote on an inquiry nobody holds', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  const id = '4a000000-0000-4000-8000-000000000001'
  const row = {
    id,
    buyerName: 'Clara',
    company: 'Rheinwerk',
    country: 'DE',
    summary: 'quote please',
    status: 'new',
    mine: false,
    receivedLabel: '2026-12-15 09:30',
    channel: 'WEB_FORM',
    email: 'clara@rheinwerk.example',
    phone: '',
    source: 'WEB_FORM',
    history: '',
    owner: 'Unassigned',
  }

  const press = async (assigned: boolean) => {
    const posts: string[] = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') !== 'POST') return Response.json({}, { status: 404 })
      posts.push(String(url).replace(`/api/merchant/inquiries/${id}/`, ''))
      return Response.json({ id: '4a000000-0000-4000-8000-000000000099', status: 'DRAFT', inquiry: { status: 'IN_PROGRESS' } })
    })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => {
      root.render(
        h(SalesInquiriesDesktop, {
          locale: 'en',
          escalationHref: '/inquiries/escalation',
          escalationLabel: 'Escalations',
          items: [{ ...row, assigned } as DesktopInquiryRow],
          liveEnabled: true,
        }),
      )
    })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')?.click())
    await act(async () => document.body.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="create-quote"]')?.click())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    await act(async () => root.unmount())
    return posts
  }

  it('claims it first', async () => {
    expect(await press(false)).toEqual(['assign', 'quote-drafts'])
  })

  it('does not take it from a colleague', async () => {
    expect(await press(true)).toEqual(['quote-drafts'])
  })
})
