// @vitest-environment happy-dom
// #2296 G1: the product and model a buyer filled in on a template's form stand on the merchant's inquiry screens, each on a
// line of its own: desktop inbox, studio and phone.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const ID = '22960000-1111-4111-8111-111111111101'
// as the storefront stores the answers to a template's product questions: labelled lines under the buyer's words
const MESSAGE = 'Two sample kits please.\n\nProduct SKU: AF-55-EU\nModel: AF-55'

type Fields = {
  readonly shippingAddress: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime: string | null
  readonly piiRedacted: boolean
}
const NEITHER: Fields = { shippingAddress: null, preferredCallTime: null, piiRedacted: false }

const inquiry = (fields: Fields) => ({
  id: ID,
  buyerName: 'Anna Keller',
  buyerCompany: 'Keller Licht GmbH',
  buyerCountry: 'DE',
  buyerEmail: fields.piiRedacted ? null : 'anna@keller-licht.example',
  buyerPhone: fields.piiRedacted ? null : '+49-30-5550101',
  channel: 'WEB_FORM' as const,
  status: 'NEW' as const,
  assigneeId: null,
  isMine: false,
  messagePreview: MESSAGE,
  message: MESSAGE,
  receivedAtIso: '2026-12-14T08:15:00.000Z',
  ...fields,
})

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset().mockRejectedValue(new Error('unexpected fetch'))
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

type Locale = 'en' | 'zh-CN'
const VIEWS: Readonly<Record<string, (fields: Fields, locale: Locale) => Promise<string>>> = {
  desktop: async (fields, locale) =>
    renderToStaticMarkup(
      createElement(SalesInquiriesDesktop, {
        locale,
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        initialInbox: { items: [inquiry(fields)] },
      }),
    ),
  studio: async (fields, locale) =>
    renderToStaticMarkup(
      createElement(InquiryStudioWorkbench, {
        locale,
        initialSnapshot: { actorRole: fields.piiRedacted ? 'viewer' : 'owner', initialSelectedInquiryId: ID, inquiries: [inquiry(fields)] },
      }),
    ),
  phone: async (fields, locale) => {
    fetchMock.mockImplementation(async (url) =>
      String(url) === `/api/merchant/inquiries/${ID}`
        ? Response.json({ inquiry: inquiry(fields), draft: null, outboundMessages: [] })
        : Response.json({ code: 'not_found' }, { status: 404 }),
    )
    await act(async () => root.render(createElement(MobileInquiryDetail, { inquiryId: ID, locale })))
    return container.innerHTML
  },
}
describe.each(Object.keys(VIEWS))('%s', (view) => {
  it('shows the product and model lines and keeps their line breaks', async () => {
    const html = await (VIEWS[view] as (fields: Fields, locale: Locale) => Promise<string>)(NEITHER, 'en')
    const doc = document.createElement('div')
    doc.innerHTML = html
    const shown = [...doc.querySelectorAll('p')].filter((el) => el.textContent?.includes('Model: AF-55'))
    expect(shown.map((el) => el.textContent)).toContain(MESSAGE)
    // a list preview may run the lines together; the opened inquiry does not
    expect(shown.some((el) => el.textContent === MESSAGE && el.classList.contains('whitespace-pre-wrap'))).toBe(true)
  })
})
