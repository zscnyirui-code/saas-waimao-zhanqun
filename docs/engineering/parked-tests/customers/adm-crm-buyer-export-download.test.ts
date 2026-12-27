// @vitest-environment happy-dom
// D4-08: the file downloaded from the customer drawer is the buyer's full data returned by the verified export request.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DrawerPrivacy } from '@/app/customers/drawer-privacy'

const CONTACT = '11111111-1111-4111-8111-111111111111'
const file = {
  contact: { id: CONTACT, name: 'Clara', email: 'clara@zeta.test' },
  inquiries: [{ id: 'i1', message: 'Need 500 panels, deliver to Hamburg.' }],
  replies: [],
  quotes: [{ id: 'q1', number: 'Q-77', currency: 'USD', totalMinor: '120000' }],
  payments: [],
  deals: [],
  notes: [],
}
let host: HTMLElement
let root: Root
let blobs: Blob[]

beforeEach(async () => {
  blobs = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:export'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function verify(action: 'export' | 'erase', response: Response) {
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    expect([input, init?.method]).toEqual([`/api/crm/contacts/${CONTACT}/privacy-requests`, 'POST'])
    return response
  })
  await act(async () =>
    root.render(
      createElement(DrawerPrivacy, {
        locale: 'en',
        tenantId: 'tenant',
        action,
        customer: { id: CONTACT, company: 'Zeta', contact: 'Clara', email: 'clara@zeta.test' },
        buildFile: () => ({ customer: { id: CONTACT } }),
        onClose: () => {},
      } as Parameters<typeof DrawerPrivacy>[0]),
    ),
  )
  await act(async () => document.querySelector<HTMLButtonElement>('[data-privacy-next="step-up"]')?.click())
  const code = document.querySelector<HTMLInputElement>('input[name="verificationCode"]')
  if (!code) throw new Error('no code field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(code, '123456')
    code.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    code.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}
const receipt = (action: string) => ({ receiptId: CONTACT, action, status: 'SUBMITTED', requestedAtIso: '2026-12-25T08:00:00.000Z' })

it('downloads the inquiries and quotes with the contact', async () => {
  await verify('export', Response.json({ ...receipt('export'), file }, { status: 201 }))
  expect(blobs).toHaveLength(1)
  const text = (await blobs[0]?.text()) ?? ''
  expect(text).toContain('Need 500 panels, deliver to Hamburg.')
  expect(text).toContain('Q-77')
  expect(text).toContain('clara@zeta.test')
})

it('downloads nothing for a wrong code or an erasure', async () => {
  await verify('export', Response.json({ code: 'unauthenticated' }, { status: 401 }))
  expect(blobs).toEqual([])
  await act(async () => root.render(null))
  await verify('erase', Response.json(receipt('erase'), { status: 201 }))
  expect(blobs).toEqual([])
})
