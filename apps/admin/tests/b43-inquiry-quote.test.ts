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

// Security review: a From line can be forged when the sender's domain publishes no DMARC policy, so a member's
// address never earns a heading that vouches for the mail.
describe('who wrote a mail in the thread', () => {
  it.each([
    ['en', 'Buyer', 'Incoming email', 'Sent from an address of your team', 'no single readable sender address', 'could not be verified'],
    ['zh-CN', '买家', '收到的邮件', '发件地址是你团队成员的邮箱', '无法读出唯一的发件地址', '无法核实发件人'],
  ])('%s: mail from a member or an unreadable sender is headed neutrally and warned about', async (locale, buyer, incoming, team, unknown, unverified) => {
    const tx = {
      query: async (sql: string) => {
        if (sql.includes('FROM inbound_message'))
          return {
            rows: [
              answer('a-own', 'Amy@Us.example '),
              answer('b-forged', 'amy@us.example', true),
              answer('c-buyer', 'jo@list.example'),
              answer('d-none', 'unknown', true),
            ],
          }
        if (sql.includes('FROM inquiry WHERE')) return { rows: [{ buyer_email: 'jo@list.example' }] }
        if (sql.includes('FROM membership')) return { rows: [{ email: 'amy@us.example' }] }
        return { rows: [] }
      },
    }
    for (const redacted of [false, true]) {
      const entries = await readInquiryThreadInTx(tx as never, { id: 'i', message: 'hello', receivedAt: new Date('2026-11-30T00:00:00Z') }, redacted)
      const box = document.createElement('div')
      box.innerHTML = renderToStaticMarkup(h(InquiryThread, { entries, locale }))
      const mails = [...box.querySelectorAll('li')]
      expect(mails.map((li) => li.querySelector('span')?.textContent)).toEqual([buyer, incoming, incoming, buyer, incoming])
      expect(mails.map((li) => li.textContent?.includes(team))).toEqual([false, true, true, false, false])
      expect(mails.map((li) => li.textContent?.includes(unverified))).toEqual([false, false, true, false, true])
      expect(mails[4]?.textContent).toContain(unknown)
      expect(mails[4]?.textContent).not.toContain('unknown@')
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

  const press = async (assigned: boolean, taken = false) => {
    const posts: string[] = []
    const bodies: string[] = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') !== 'POST')
        return taken ? Response.json({ inquiry: { id, assigneeName: 'Ben Lim' }, draft: null, outboundMessages: [] }) : Response.json({}, { status: 404 })
      posts.push(String(url).replace(`/api/merchant/inquiries/${id}/`, ''))
      bodies.push(String(init?.body))
      if (taken) return Response.json({ code: 'conflict', reason: 'assigned_elsewhere' }, { status: 409 })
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
    const said = document.body.textContent ?? ''
    await act(async () => root.unmount())
    return { posts, bodies, said }
  }

  it('claims it first, and only if it is still free', async () => {
    const { posts, bodies } = await press(false)
    expect(posts).toEqual(['assign', 'quote-drafts'])
    expect(JSON.parse(bodies[0] ?? '{}')).toEqual({ onlyIfFree: true })
  })

  it('does not take it from a colleague', async () => {
    expect((await press(true)).posts).toEqual(['quote-drafts'])
  })

  it('says who has it when a colleague took it since the list was read', async () => {
    const { posts, said } = await press(false, true)
    expect(posts).toEqual(['assign'])
    expect(said).toContain('Ben Lim has this inquiry')
  })
})
