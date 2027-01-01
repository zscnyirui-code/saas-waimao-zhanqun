// @vitest-environment happy-dom
// #2296: desktop inbox, studio and phone show the delivery address and the call time as labelled fields, in English and Chinese.
// A read-only member sees that there is an address, not the address.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const ID = '22960000-1111-4111-8111-111111111101'
const ADDRESS = 'Industriestr. 14, 80331 Munich'
const CALL_TIME = '16:30 UTC'
const MESSAGE = 'Two sample kits please.'

type Fields = {
  readonly shippingAddress: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime: string | null
  readonly piiRedacted: boolean
}
const FULL: Fields = { shippingAddress: ADDRESS, hasShippingAddress: true, preferredCallTime: CALL_TIME, piiRedacted: false }
/** what the server sends to a read-only member */
const REDACTED: Fields = { shippingAddress: null, hasShippingAddress: true, preferredCallTime: CALL_TIME, piiRedacted: true }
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
const LABELS: Readonly<Record<Locale, readonly [RegExp, RegExp, RegExp]>> = {
  en: [/^shipping address$/i, /^preferred call time$/i, /redacted/i],
  'zh-CN': [/^收货地址$/, /^预约通话时间$/, /已脱敏/],
}

/** The value that stands next to a label, or null when the label is not on the page. */
function shownAs(html: string, label: RegExp): string | null {
  const doc = document.createElement('div')
  doc.innerHTML = html
  const found = [...doc.querySelectorAll('*')].find((el) => el.children.length === 0 && label.test(el.textContent?.trim() ?? ''))
  return found ? (found.nextElementSibling?.textContent?.trim() ?? '') : null
}

describe.each(Object.keys(VIEWS))('%s', (view) => {
  const show = VIEWS[view] as (fields: Fields, locale: Locale) => Promise<string>

  it.each(['en', 'zh-CN'] as const)('names and shows both values in %s, apart from the message', async (locale) => {
    const html = await show(FULL, locale)
    const [address, callTime] = LABELS[locale]
    expect(shownAs(html, address)).toBe(ADDRESS)
    expect(shownAs(html, callTime)).toBe(CALL_TIME)
    expect(html).toContain(MESSAGE)
  })

  it.each(['en', 'zh-CN'] as const)('tells a read-only member in %s only that there is an address', async (locale) => {
    const html = await show(REDACTED, locale)
    const [address, callTime, redacted] = LABELS[locale]
    expect(shownAs(html, address)).toMatch(redacted)
    expect(shownAs(html, callTime)).toBe(CALL_TIME)
    expect(html).not.toContain('Industriestr')
  })

  it.each(['en', 'zh-CN'] as const)('has no empty fields in %s when the buyer gave neither', async (locale) => {
    const html = await show(NEITHER, locale)
    const [address, callTime] = LABELS[locale]
    expect([shownAs(html, address), shownAs(html, callTime)]).toEqual([null, null])
  })
})

it('even if an address reached the page of a read-only member, no view shows it', async () => {
  for (const [view, show] of Object.entries(VIEWS)) expect(await show({ ...REDACTED, shippingAddress: ADDRESS }, 'en'), view).not.toContain('Industriestr')
})
