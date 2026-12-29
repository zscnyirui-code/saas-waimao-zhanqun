// @vitest-environment happy-dom
// Batch 45, payment request detail: a money action is offered only to the roles the server lets through, the others are
// told who can, and a refusal is never called an unconnected endpoint.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BankSlipPanel } from '@/app/quotes/payments/[requestId]/bank-slip-panel'
import { PaymentRequestDetailWorkbench } from '@/app/quotes/payments/[requestId]/payment-request-detail-workbench'

const ID = '45000000-0000-4000-8000-000000000001'
const snapshot = {
  paymentRequest: {
    id: ID,
    milestoneSequence: 1,
    milestoneKind: 'DEPOSIT',
    method: 'BANK_TRANSFER',
    status: 'PENDING',
    currency: 'USD',
    amountMinor: '125000',
    paidMinor: '0',
    createdAtIso: '2026-12-28T00:00:00.000Z',
    expiresAtIso: '2099-01-01T00:00:00.000Z',
  },
  events: [],
  b007Connected: true,
  b008Connected: true,
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const mount = (locale: 'en' | 'zh-CN', viewerRole: string) =>
  act(async () =>
    root.render(h(PaymentRequestDetailWorkbench, { requestId: ID, locale, viewerRole, pollingEnabled: false, initialSnapshot: snapshot as never })),
  )
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)

describe('mark paid offline', () => {
  it.each([
    ['en', /owner or a finance member/i],
    ['zh-CN', /所有者或财务/],
  ] as const)('%s: is off for an admin, who is told who can', async (locale, who) => {
    await mount(locale, 'ADMIN')
    expect($<HTMLButtonElement>('[data-pr-action-trigger="offline"]')?.disabled).toBe(true)
    expect($('[data-pr-permission-reason="offline"]')?.textContent).toMatch(who)
  })

  it.each(['OWNER', 'FINANCE'])('is on for %s', async (role) => {
    await mount('en', role)
    expect($<HTMLButtonElement>('[data-pr-action-trigger="offline"]')?.disabled).toBe(false)
  })
})

describe('a refused action', () => {
  it.each(['offline', 'share'])('%s: says it was refused, not that the endpoint is unconnected, and offers no retry', async (action) => {
    vi.stubGlobal('fetch', async () => Response.json({ code: 'forbidden' }, { status: 403 }))
    await mount('en', 'OWNER')
    await act(async () => $<HTMLButtonElement>(`[data-pr-action-trigger="${action}"]`)?.click())
    const type = async (name: string, value: string) => {
      const el = $<HTMLInputElement>(`[data-pr-offline-field="${name}"]`)
      if (!el) return
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await type('bankReference', 'TT20261229AB')
    await type('note', 'seen on the statement')
    const confirm = () => $<HTMLButtonElement>('[data-pr-confirm-submit]')
    for (let i = 0; i < 2 && !$('[role="alert"]'); i++) {
      const box = $<HTMLInputElement>('[role="dialog"] input[type="checkbox"], dialog input[type="checkbox"]')
      if (box && !box.checked) await act(async () => box.click())
      await act(async () => confirm()?.click())
    }
    const alert = $('[role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(/refused|may not/i)
    expect(alert).not.toMatch(/unconnected/i)
    expect($('[data-pr-retry]')).toBeNull()
  })
})

describe('slip decisions', () => {
  it('tells a role that cannot decide who can', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        paymentRequest: { currency: 'USD', amountMinor: '125000', status: 'PENDING' },
        bankSlips: [
          {
            id: 's',
            source: 'BUYER',
            status: 'SUBMITTED',
            currency: 'USD',
            amountMinor: '125000',
            payerReference: null,
            slipStorageKey: 'k',
            createdAtIso: '2026-12-28T00:00:00.000Z',
            reviewNote: null,
          },
        ],
      }),
    )
    await act(async () => root.render(h(BankSlipPanel, { requestId: ID, locale: 'en', canReview: false })))
    await vi.waitFor(() => expect($('[data-slip-review-only]')?.textContent).toMatch(/owner or a finance member/i))
    expect($('[data-slip-confirm]')).toBeNull()
  })
})
