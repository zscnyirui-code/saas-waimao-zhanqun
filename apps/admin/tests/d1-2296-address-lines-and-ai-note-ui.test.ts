// @vitest-environment happy-dom
// #2296, browser round (K9, K10): desktop inbox, studio and phone show the delivery address with the buyer's line breaks, and the note at the
// AI button promises what the masking does: known details where they are recognised, nothing about other people and other addresses.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const ID = '22960000-1111-4111-8111-111111111101'
const ADDRESS = 'Keller Licht GmbH\nIndustriestr. 14\n80331 Munich'
const CALL_TIME = '16:30 UTC'
const MESSAGE = 'Two sample kits please.'

type Fields = {
  readonly shippingAddress: string | null
  readonly hasShippingAddress?: boolean
  readonly preferredCallTime: string | null
  readonly piiRedacted: boolean
}
const FULL: Fields = { shippingAddress: ADDRESS, hasShippingAddress: true, preferredCallTime: CALL_TIME, piiRedacted: false }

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
const LABELS: Readonly<Record<Locale, RegExp>> = { en: /^shipping address$/i, 'zh-CN': /^收货地址$/ }

/** The nearest element, from here up, with a class that matches: what counts for an inherited style. */
function nearest(from: Element | null, pattern: RegExp): string | null {
  for (let el = from; el; el = el.parentElement) {
    const found = [...el.classList].find((name) => pattern.test(name))
    if (found) return found
  }
  return null
}

describe.each(Object.keys(VIEWS))('K9: %s', (view) => {
  it.each(['en', 'zh-CN'] as const)('shows the address in %s with its line breaks', async (locale) => {
    const page = document.createElement('div')
    page.innerHTML = await (VIEWS[view] as (fields: Fields, locale: Locale) => Promise<string>)(FULL, locale)
    const label = [...page.querySelectorAll('*')].find((el) => el.children.length === 0 && LABELS[locale].test(el.textContent?.trim() ?? ''))
    let value = label?.nextElementSibling ?? null
    expect(value?.textContent?.trim()).toBe(ADDRESS)
    while (value?.children.length === 1) value = value.children[0] ?? null
    expect(nearest(value, /^whitespace-/)).toBe('whitespace-pre-wrap')
    expect(nearest(value, /^(?:\[overflow-wrap:.*\]|break-words|break-normal|wrap-.*)$/)).toMatch(/^(?:\[overflow-wrap:anywhere\]|wrap-anywhere)$/)
  })
})

// ---- K10 ----------------------------------------------------------------------------------------------------------------------

const SRC = join(import.meta.dirname, '../src')
/** every wording of the note in the admin, by file */
const NOTES = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.json'))
  .flatMap((file) =>
    [...readFileSync(join(SRC, file), 'utf8').matchAll(/"aiPrivacyNote":\s*("(?:[^"\\]|\\.)*")/g)].map(
      (found) => [file, JSON.parse(found[1] as string) as string] as const,
    ),
  )

describe('K10: the note at the AI button', () => {
  it('exists in English and Chinese', () => {
    expect(NOTES.some(([, note]) => /\p{Script=Han}/u.test(note))).toBe(true)
    expect(NOTES.some(([, note]) => !/\p{Script=Han}/u.test(note))).toBe(true)
  })

  it.each(NOTES)('%s: %s', (_file, note) => {
    const chinese = /\p{Script=Han}/u.test(note)
    // the part about what is not masked, and the rest
    const not = (chinese ? /[^。；，]*不(?:会|会被|被)?遮盖/ : /[^.;]*\bnot\b[^.;]*/).exec(note)?.[0] ?? ''
    const masked = note.replace(not, '')
    const [says, leaves, strong] = chinese
      ? [[/联系方式/, /已知姓名|已知的姓名/, /收货地址/, /识别/, /AI/], [/其他人/, /其他[^。]*地址/], /全部|所有|始终|一定|保证|完全|绝不/]
      : [
          [/contact/i, /known names/i, /(?:shipping|delivery) address/i, /recogni[sz]ed/i, /AI provider/],
          [/other people/i, /other (?:street )?addresses/i],
          /\b(?:all|always|every|guarantee\w*|never|fully|completely)\b/i,
        ]
    for (const said of says) expect(masked).toMatch(said)
    for (const left of leaves) expect(not).toMatch(left)
    expect(note).not.toMatch(strong)
  })
})
