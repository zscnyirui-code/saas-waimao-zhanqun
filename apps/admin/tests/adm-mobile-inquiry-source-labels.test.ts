// @vitest-environment happy-dom
// The phone inbox and detail name the source of an inquiry in words, never as the stored code.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

// every value the inquiry.channel check constraint allows (0500_d1_inquiry_intake.sql)
const LABELS = {
  WEB_FORM: ['网站表单', 'Web form'],
  WEB_CHAT: ['网站聊天', 'Web chat'],
  EMAIL: ['邮件', 'Email'],
  WHATSAPP: ['WhatsApp', 'WhatsApp'],
  TELEGRAM: ['Telegram', 'Telegram'],
  ZALO: ['Zalo', 'Zalo'],
  TRADE_SHOW: ['展会', 'Trade show'],
  MANUAL: ['手动录入', 'Manual entry'],
} as const
const ID = '11111111-1111-4111-8111-111111111101'
const row = (channel: string, n: number) => ({
  id: ID.slice(0, -1) + n,
  buyerName: 'B',
  buyerCompany: 'C',
  buyerCountry: 'DE',
  buyerEmail: null,
  buyerPhone: null,
  channel,
  status: 'NEW',
  assigneeId: null,
  isMine: false,
  messagePreview: 'm',
  message: 'm',
  receivedAtIso: '2026-12-14T08:15:00.000Z',
  piiRedacted: false,
})

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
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

describe.each([
  ['zh-CN', 0],
  ['en', 1],
] as const)('%s', (locale, i) => {
  it('inbox rows', async () => {
    const items = Object.keys(LABELS).map(row)
    fetchMock.mockReset().mockImplementation(async () => Response.json({ items, total: items.length, page: 1, pageSize: 20 }))
    await act(async () => root.render(h(MobileInquiriesLive, { locale, autoLoad: true })))
    const lines = [...container.querySelectorAll('li a > p:first-of-type')].map((p) => p.textContent)
    expect(lines).toEqual(Object.values(LABELS).map((label) => `C · DE · ${label[i]}`))
  })

  it.each(Object.entries(LABELS))('detail %s', async (channel, label) => {
    fetchMock.mockReset().mockImplementation(async () => Response.json({ inquiry: row(channel, 1), draft: null, outboundMessages: [] }))
    await act(async () => root.render(h(MobileInquiryDetail, { inquiryId: ID, locale })))
    expect(container.querySelector('header time')?.parentElement?.textContent).toMatch(new RegExp(` · ${label[i]}$`))
  })
})
