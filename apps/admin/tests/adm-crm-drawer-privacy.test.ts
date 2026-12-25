// #17: on the real page the customer drawer files recorded privacy requests and shows no control without an action.
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const host = document.body.appendChild(document.createElement('div'))
const root = createRoot(host)
afterEach(() => act(() => root.unmount()))

const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())

it('exports and erases through the authenticator-verified contact request', async () => {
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
            id: '11111111-1111-4111-8111-111111111111',
            company: 'Roy Ltd',
            contact: 'Ann',
            email: 'ann@roy.test',
            country: 'DE',
            domain: 'roy.test',
            inquiriesCount: 0,
            revenueAmount: 0,
            revenueDisplay: '—',
            lastInteraction: '2026-12-25',
            stage: 'newLead',
            tag: '—',
            source: 'Fair',
            owner: 'Owner',
          },
        ],
      }),
    ),
  )
  await click('tbody [data-action="open-customer-detail"]')
  const sheet = () => document.querySelector('[data-slot="sheet-content"]')?.textContent ?? ''
  expect(sheet()).not.toContain('Share profile')
  expect(sheet()).not.toContain('New quote')

  for (const action of ['export', 'erase'] as const) {
    await click(`[data-action="open-privacy-${action}"]`)
    expect(document.querySelector('dialog[data-dialog-kind="contact-privacy"]')?.getAttribute('data-privacy-action')).toBe(action)
    await click('[data-privacy-next="step-up"]')
    expect(document.querySelector('input[name="verificationCode"]')).not.toBeNull()
    await click('dialog[data-dialog-kind="contact-privacy"] button[aria-label]')
  }
})
