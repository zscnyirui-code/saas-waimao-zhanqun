// @vitest-environment happy-dom
// Batch 44: the editor offers approve and send back to an approver, and "Create quote" links to the new draft.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
const QUOTE = '4a000000-0000-4000-8000-000000000044'

async function mount(view: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(view))
  await settle()
  return host
}
const press = async (selector: string) => {
  const button = document.body.querySelector<HTMLElement>(selector)
  expect(button, selector).not.toBeNull()
  await act(async () => button?.click())
  await settle()
}

const snapshot = (approval: Record<string, unknown>) => ({
  actorRole: 'OWNER',
  canDirectSend: true,
  storedQuote: true,
  approval,
  quote: { id: QUOTE, status: 'DRAFT', currency: 'USD', version: 1, locale: 'en' },
  lines: [{ id: 'l1', kind: 'ITEM', description: 'Lamp', quantity: '1', unit: 'pcs', unitPriceMinor: '1000' }],
})
const waiting = { canSubmit: false, state: 'PENDING', reason: null, canDecide: true, approvalId: 'ap-1', requestedBy: 'Member sales' }

describe('the editor of a waiting quote', () => {
  it.each(['en', 'zh-CN'] as const)('%s: says it waits and approves it', async (locale) => {
    const posts: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push({ url: String(url), body: JSON.parse(String(init.body)) })
      return init?.method === 'POST' ? Response.json({ status: 'APPROVED', buyerViewUrl: 'https://b.example/q/1' }) : Response.json({}, { status: 500 })
    })
    const host = await mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale, autoFetch: false, initialSnapshot: snapshot(waiting) } as never))
    const box = host.querySelector('[data-quote-decision]')
    expect(box?.textContent).toContain('Member sales')
    expect(box?.textContent).toContain(locale === 'en' ? 'waiting for your approval' : '等待你审批')
    await press('[data-quote-decide="approve"]')
    expect(posts).toEqual([{ url: '/api/merchant/workflows/approvals/ap-1', body: { decision: 'APPROVE' } }])
    expect(host.querySelector('[data-quote-decision]')).toBeNull()
    expect(host.textContent).toContain('https://b.example/q/1')
  })

  it('sends it back with a reason, which is required', async () => {
    const posts: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body)))
      return Response.json({ status: 'REJECTED' })
    })
    const host = await mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale: 'en', autoFetch: false, initialSnapshot: snapshot(waiting) } as never))
    await press('[data-quote-decide="send-back"]')
    expect(posts).toEqual([])
    const reason = host.querySelector<HTMLTextAreaElement>('[data-quote-decision] textarea')
    expect(reason).not.toBeNull()
    // keyboard users are taken to the field, and told what is missing instead of meeting a dead button
    expect(document.activeElement).toBe(reason)
    expect(reason?.getAttribute('aria-invalid')).toBeNull()
    await press('[data-quote-decide="send-back"]')
    expect(posts).toEqual([])
    expect(reason?.getAttribute('aria-invalid')).toBe('true')
    const described = document.getElementById(reason?.getAttribute('aria-describedby') ?? '')
    expect(described?.textContent).toContain('Write what should change')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'price too low')
      reason?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('[data-quote-decide="send-back"]')
    expect(posts).toEqual([{ decision: 'REJECT', reason: 'price too low' }])
  })
})

describe('batch 45: one way to approve', () => {
  it('offers no second "approve" button beside the waiting request', async () => {
    const host = await mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale: 'en', autoFetch: false, initialSnapshot: snapshot(waiting) } as never))
    expect(host.querySelector('[data-quote-decide="approve"]')).not.toBeNull()
    expect(host.querySelector('[data-quote-action="open-send-confirm"]')).toBeNull()
  })

  it('keeps the send button when nothing waits for a decision', async () => {
    const none = { ...waiting, state: null, approvalId: null }
    const host = await mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale: 'en', autoFetch: false, initialSnapshot: snapshot(none) } as never))
    expect(host.querySelector('[data-quote-action="open-send-confirm"]')).not.toBeNull()
  })
})

describe('batch 45: a quote sent back', () => {
  it('says why at the top of the editor', async () => {
    const back = { canSubmit: true, state: 'REJECTED', reason: 'Price is too low' }
    const host = await mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale: 'en', autoFetch: false, initialSnapshot: snapshot(back) } as never))
    const notice = host.querySelector('[data-quote-sent-back]')
    expect(notice?.textContent).toContain('Price is too low')
    const form = host.querySelector('form')
    expect(form && notice && notice.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('an approver with unsaved edits', () => {
  const edit = async (host: HTMLElement, value: string) => {
    const price = [...host.querySelectorAll('input')].find((input) => input.value === '1000')
    expect(price).toBeDefined()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(price, value)
      price?.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const editor = () => mount(h(QuoteEditorWorkbench, { quoteId: QUOTE, locale: 'en', autoFetch: false, initialSnapshot: snapshot(waiting) } as never))

  it('cannot approve them away, and is told what to do', async () => {
    const posts: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)))
      return Response.json({ status: 'REJECTED' })
    })
    const host = await editor()
    await edit(host, '2500')
    const approve = host.querySelector<HTMLButtonElement>('[data-quote-decide="approve"]')
    expect(approve?.disabled).toBe(true)
    const why = document.getElementById(approve?.getAttribute('aria-describedby') ?? '')?.textContent ?? ''
    expect(why).toContain('Save or discard your changes first')
    expect(why).toContain('Saving withdraws the request')
    await press('[data-quote-decide="approve"]')
    expect(posts).toEqual([])

    // sending back stays possible, says the edits are not part of it, and keeps them
    await press('[data-quote-decide="send-back"]')
    const reason = host.querySelector<HTMLTextAreaElement>('[data-quote-decision] textarea')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'price too low')
      reason?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('[data-quote-decide="send-back"]')
    expect(posts).toEqual([{ decision: 'REJECT', reason: 'price too low' }])
    expect(host.querySelector('[data-quote-decided]')?.textContent).toContain('Your unsaved changes were not sent')
    expect([...host.querySelectorAll('input')].some((input) => input.value === '2500')).toBe(true)
  })

  it('sees the issued version after approving, with the buyer link kept', async () => {
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ status: 'APPROVED', buyerViewUrl: 'https://b.example/q/1' })
      const issued = snapshot({ canSubmit: false, state: null, reason: null })
      return Response.json({
        ...issued,
        quote: { ...issued.quote, status: 'SENT', version: 2 },
        lines: [{ ...issued.lines[0], unitPriceMinor: '3000' }],
      })
    })
    const host = await editor()
    await press('[data-quote-decide="approve"]')
    expect([...host.querySelectorAll('input')].some((input) => input.value === '3000')).toBe(true)
    expect(host.querySelector('[data-quote-decided]')?.textContent).toContain('https://b.example/q/1')
  })
})

describe('the quote list filter', () => {
  const row = (id: string, number: string, awaitingApproval: boolean) => ({
    id,
    number,
    status: 'DRAFT',
    currency: 'USD',
    totalMinor: '1000',
    ...(awaitingApproval ? { awaitingApproval } : {}),
  })
  const list = (initialStatus?: string, quotes = [row('a', 'Q-WAITS', true), row('b', 'Q-DRAFT', false)]) =>
    mount(
      h(SalesQuotesDesktop, {
        locale: 'en',
        liveEnabled: true,
        ...(initialStatus ? { initialStatus } : {}),
        initialSnapshot: {
          quotes,
          awaitingApprovalTotal: 21,
          paymentRequests: [],
          channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
        },
      } as never),
    )
  const pick = async (host: HTMLElement, value: string) => {
    const select = host.querySelector<HTMLSelectElement>('[data-quote-filter="status"]')
    await act(async () => {
      if (select) select.value = value
      select?.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const shown = (host: HTMLElement) => ['Q-WAITS', 'Q-DRAFT'].filter((n) => host.querySelector('tbody')?.textContent?.includes(n))

  it('keeps a waiting quote out of "Draft" and offers it under its own name with the count', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    const host = await list()
    expect(host.querySelector('option[value="waiting"]')?.textContent).toBe('Waiting for approval (21)')
    await pick(host, 'draft')
    expect(shown(host)).toEqual(['Q-DRAFT'])
    await pick(host, 'waiting')
    // the server holds more than this page, so the filter is asked of it
    expect(assign).toHaveBeenCalledWith('/quotes?status=waiting')
  })

  it('opens filtered from the address, and says nothing matches when nothing waits', async () => {
    const host = await list('waiting')
    expect(host.querySelector<HTMLSelectElement>('[data-quote-filter="status"]')?.value).toBe('waiting')
    expect(shown(host)).toEqual(['Q-WAITS'])
    document.body.innerHTML = ''
    const empty = await list('waiting', [])
    expect(empty.querySelector('tbody')?.textContent).toContain('No matching quotes')
  })
})

describe('Create quote from an inquiry', () => {
  it('links straight to the new draft', async () => {
    const id = '4a000000-0000-4000-8000-000000000001'
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? Response.json({ id: QUOTE, status: 'DRAFT' }) : Response.json({}, { status: 404 }),
    )
    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'en',
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalations',
        items: [
          {
            id,
            buyerName: 'Clara',
            company: 'Rheinwerk',
            country: 'DE',
            summary: 'quote please',
            status: 'processing',
            mine: true,
            receivedLabel: '2026-12-15 09:30',
            channel: 'WEB_FORM',
            email: 'clara@rheinwerk.example',
            phone: '',
            source: 'WEB_FORM',
            history: '',
            owner: 'Me',
          } as DesktopInquiryRow,
        ],
        liveEnabled: true,
      }),
    )
    await press('[data-action="open-inquiry-studio"]')
    await press('[data-inquiry-followup-action="create-quote"]')
    const href = document.body.querySelector('[data-inquiry-quote-link]')?.getAttribute('href') ?? ''
    expect(href.startsWith(`/quotes/editor/${QUOTE}?`)).toBe(true)
  })
})
