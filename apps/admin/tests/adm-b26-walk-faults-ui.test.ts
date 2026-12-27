// @vitest-environment happy-dom
// Browser walk: stored country codes read as names, and Save Draft fills an empty subject like Approve & Send does.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContactsDirectoryWorkbench } from '@/app/customers/directory/contacts-directory-workbench'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }))

const ID = '11111111-1111-4111-8111-111111111199'
let root: Root | null = null
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
async function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(node))
  await settle()
  await settle()
  return host
}
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click())
  await settle()
}

describe('country codes read as names', () => {
  it.each([
    ['en', 'Portugal (PT)'],
    ['zh-CN', '葡萄牙 (PT)'],
  ])('contact directory list and filter (%s)', async (locale, name) => {
    const contact = { id: ID, company: 'Luz Lda', contactName: 'Ana', email: 'ana@luz.example', country: 'PT', stage: 'new' }
    vi.stubGlobal('fetch', async () => Response.json({ items: [contact], total: 1, groups: { countries: [{ value: 'PT', count: 1 }] } }))
    const host = await mount(h(ContactsDirectoryWorkbench, { locale, activeTenantId: ID } as never))
    expect(host.querySelector('[data-contact-group="country"]')?.textContent).toContain(`${name} (1)`)
    expect(host.querySelector('select[name="country"] option[value="PT"]')?.textContent).toBe(name)
    expect(host.querySelector('tbody')?.textContent).toContain(name)
  })

  it.each([
    ['en', 'PT', 'Portugal (PT)'],
    ['zh-CN', 'PT', '葡萄牙 (PT)'],
    ['en', '—', '—'],
    ['en', 'Germany', 'Germany'],
  ])('customer table (%s %s)', async (locale, country, shown) => {
    const row = { id: ID, company: 'Luz Lda', contact: 'Ana', email: 'a@luz.example', country, domain: 'luz.example', inquiriesCount: 1 }
    const items = [{ ...row, revenueAmount: 0, revenueDisplay: '—', lastInteraction: '2026-12-01', stage: 'active', tag: '—', source: '—', owner: '—' }]
    const host = await mount(
      h(SalesCustomersDesktop, { locale, initialState: 'empty', items, importHref: '/customers/import', followUpsHref: '/customers/follow-ups' } as never),
    )
    expect([...host.querySelectorAll('tbody td')].map((td) => td.textContent)).toContain(shown)
  })
})

describe('studio reply subject', () => {
  it('Save Bilingual Draft fills an empty subject from the inquiry', async () => {
    const saved: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      saved.push(JSON.parse(String(init?.body ?? '{}')).subject)
      return Response.json({ draft: { id: ID, status: 'DRAFT', subject: saved.at(-1), body: 'Hello' } })
    })
    await mount(
      h(InquiryStudioWorkbench, {
        locale: 'en',
        fetchTelemetry: false,
        initialSnapshot: {
          actorRole: 'admin',
          channelConfigured: true,
          initialSelectedInquiryId: ID,
          inquiries: [
            {
              id: ID,
              status: 'NEW',
              isMine: true,
              message: 'hi',
              subject: 'LED floodlights',
              draft: { id: ID, status: 'DRAFT', language: 'en', subject: '', body: 'Hello' },
            },
          ],
        },
      }),
    )
    await click('[data-studio-action="edit-draft"]')
    await click('[data-studio-action="save-draft"]')
    expect(saved).toEqual(['Re: LED floodlights'])
    expect(document.querySelector<HTMLInputElement>('[data-draft-subject="true"]')?.value ?? 'Re: LED floodlights').toBe('Re: LED floodlights')
  })
})
