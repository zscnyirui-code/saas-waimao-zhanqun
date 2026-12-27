// @vitest-environment happy-dom
// D4-03: the customer drawer on /customers shows the stored inquiries, replies, quotes and notes, newest first,
// and says "no interactions" only when there are none.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'

const CONTACT = '11111111-1111-4111-8111-111111111111'
const EMPTY = 'No recorded interactions yet'
const none = { replies: [], payments: [], notes: [], inquiries: [], quotes: [], deals: [] }
let detail: () => Response
let host: HTMLElement
let root: Root
const reads: string[] = []

beforeEach(() => {
  reads.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (input: string) => {
    reads.push(input)
    return detail()
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

/** The shape GET /api/crm/contacts/[contactId] answers with. */
const body = (records: object) => ({
  ...none,
  ...records,
  contact: {
    id: CONTACT,
    company: 'Roy Ltd',
    contactName: 'Ann',
    email: 'ann@roy.test',
    country: 'DE',
    source: 'INQUIRY',
    ownerId: null,
    ownerName: '',
    handoffFrom: null,
    handoffFromName: null,
    updatedAtIso: '2026-12-20T08:00:00.000Z',
    category: '',
    level: '',
    tags: [],
  },
})

async function openDrawer() {
  await act(async () =>
    root.render(
      createElement(SalesCustomersDesktop, {
        locale: 'en',
        importHref: '/customers/import',
        importLabel: 'Import',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: 'Follow-ups',
        privacyTenantId: 'tenant',
        items: [
          {
            id: CONTACT,
            company: 'Roy Ltd',
            contact: 'Ann',
            email: 'ann@roy.test',
            country: 'DE',
            domain: 'roy.test',
            inquiriesCount: 1,
            revenueAmount: 0,
            revenueDisplay: '—',
            lastInteraction: '2026-12-20',
            stage: 'active',
            tag: '—',
            source: 'INQUIRY',
            owner: 'Owner',
          },
        ],
      }),
    ),
  )
  await act(async () => {
    document.querySelector<HTMLButtonElement>('tbody [data-action="open-customer-detail"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const sheet = document.querySelector('[data-slot="sheet-content"]')
  if (!sheet) throw new Error('drawer did not open')
  return sheet.textContent ?? ''
}

it('lists the stored records of this customer, newest first', async () => {
  detail = () =>
    Response.json(
      body({
        inquiries: [{ id: 'a1', subject: 'Need 500 panels', status: 'NEW', occurredAtIso: '2026-12-01T08:00:00.000Z', summary: 'LED, 60x60' }],
        replies: [{ id: 'a2', subject: 'Re: panels', summary: 'Ships in 4 weeks', sentVia: 'COPY', status: 'COPY', occurredAtIso: '2026-12-02T08:00:00.000Z' }],
        quotes: [{ id: 'a3', quoteNumber: 'Q-77', amountDisplay: 'USD 1200.00', status: 'SENT', occurredAtIso: '2026-12-03T08:00:00.000Z', summary: '' }],
        notes: [{ id: 'a4', summary: 'Called her on Friday', author: 'Owner', occurredAtIso: '2026-12-04T08:00:00.000Z' }],
      }),
    )
  const text = await openDrawer()
  expect(reads).toContain(`/api/crm/contacts/${CONTACT}`)
  expect(text).not.toContain(EMPTY)
  const positions = ['Called her on Friday', 'Q-77', 'Re: panels', 'Need 500 panels'].map((part) => text.indexOf(part))
  expect(positions).not.toContain(-1)
  expect(positions).toEqual([...positions].sort((x, y) => x - y))
})

it('says there are none only after reading an empty record', async () => {
  detail = () => Response.json(body({}))
  expect(await openDrawer()).toContain(EMPTY)
  expect(reads).toContain(`/api/crm/contacts/${CONTACT}`)
})

it('does not claim there are none when the records could not be read', async () => {
  detail = () => Response.json({ code: 'external_unavailable' }, { status: 503 })
  expect(await openDrawer()).not.toContain(EMPTY)
})
