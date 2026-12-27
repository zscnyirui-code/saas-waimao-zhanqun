// @vitest-environment happy-dom
// Faults found in a browser walk, on the screens: the pages say what is stored and what really happened to a mail.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeDeliveryStatus, parseDeliveriesSnapshotPayload } from '@/app/inquiries/notification-recovery/notification-recovery-model'
import { InquiryNotificationRecoveryWorkbench } from '@/app/inquiries/notification-recovery/notification-recovery-workbench'
import { normalizeInquiryDeliveries } from '@/app/inquiries/studio/inquiry-studio-model'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const ID = '11111111-1111-4111-8111-111111111188'
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(node))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  return host
}
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLButtonElement>(selector)?.click())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

const row = {
  id: ID,
  status: 'won' as const,
  mine: true,
  buyerName: 'Elena',
  company: 'Nordic',
  country: 'SE',
  summary: 'Need floodlights.',
  receivedLabel: '2026-12-15 09:30',
  channel: 'FORM',
  email: 'elena@nordic.example',
  phone: '—',
  source: 'FORM',
  history: '—',
  owner: '—',
}
const studio = (draft: object | null, extra: object = {}) =>
  h(InquiryStudioWorkbench, {
    locale: 'en',
    initialSnapshot: {
      actorRole: 'admin',
      channelConfigured: true,
      initialSelectedInquiryId: ID,
      inquiries: [{ id: ID, status: 'IN_PROGRESS', isMine: true, message: 'first message', draft: draft as never, ...extra }],
    },
  })

describe('inquiry walk faults on screen', () => {
  it.each([
    ['WON', 'won', /stays Won/],
    ['NEGOTIATING', 'negotiating', /stays Negotiating/],
  ])('"Mark in progress" on a %s inquiry shows the stored status', async (stored, shown, words) => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/assign') ? Response.json({ inquiry: { id: ID, status: stored } }) : new Response('{}', { status: 404 }),
    )
    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'en',
        escalationHref: '/e',
        escalationLabel: 'E',
        items: [{ ...row, status: shown as never }],
        liveEnabled: true,
      }),
    )
    await click('[data-action="open-inquiry-studio"]')
    await click('[data-inquiry-followup-action="status-processing"]')
    expect(document.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe(shown)
    const receipt = document.querySelector('[data-inquiry-followup-receipt="persisted"]')?.textContent ?? ''
    expect(receipt).toMatch(words)
    expect(receipt).not.toMatch(/moved to In progress/)
  })

  it('accepted by the provider is "sent", not "delivered"', () => {
    expect(normalizeDeliveryStatus('SENT')).toBe('sent')
    expect(normalizeDeliveryStatus('DELIVERED')).toBe('delivered')
    expect(normalizeInquiryDeliveries([{ id: 'a', channel: 'email', status: 'sent' }])[0]?.status).toBe('sent')
    const snapshot = parseDeliveriesSnapshotPayload({ items: [{ id: 'a', status: 'SENT' }] }, ID)
    expect(snapshot).toMatchObject({ deliveredCount: 0, failedCount: 0, queuedCount: 0 })
  })

  it('a refused data call does not read "Healthy"', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 403 }))
    const host = await mount(h(InquiryNotificationRecoveryWorkbench, { locale: 'en' }))
    expect(host.querySelector('[data-permission-state="readonly"]')).not.toBeNull()
    expect(host.querySelector('[data-recovery-healthy]')).toBeNull()
  })

  it('the studio shows the later mails of the buyer', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url === `/api/merchant/inquiries/${ID}`
        ? Response.json({
            thread: [
              { id: ID, kind: 'buyer', atIso: '2026-12-15T09:00:00.000Z', body: 'first message' },
              { id: 'm2', kind: 'buyer', atIso: '2026-12-16T09:00:00.000Z', body: 'second mail from the buyer' },
            ],
          })
        : new Response('{}', { status: 404 }),
    )
    const host = await mount(studio(null))
    expect(host.textContent).toContain('second mail from the buyer')
  })

  it('a successful channel retry clears the failed state, and the timeline has no raw codes', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/retry'))
        return Response.json({ deliveryId: 'd2', targetEmail: 'b@x.example', delivery: { id: 'd2', channel: 'email', status: 'sent' } })
      return new Response('{}', { status: 404 })
    })
    const failed = { id: '', status: 'FAILED', subject: 'Re', body: 'Hello', failureReason: 'provider_rejected:422' }
    const host = await mount(
      studio(failed, {
        deliveries: [{ id: 'd1', channel: 'email', status: 'failed' }],
        events: [{ id: 'e1', kind: 'REPLY_SENT' }],
      }),
    )
    expect(host.querySelector('[data-events-timeline]')?.textContent).not.toContain('REPLY_SENT')
    expect(host.querySelector('[data-inq-state="send_failed_retry"]')).not.toBeNull()
    await click('[data-delivery-retry]')
    expect(host.querySelector('[data-inq-state="send_failed_retry"]')).toBeNull()
    expect(host.querySelector('[data-receipt-transport="live_sent"]')).not.toBeNull()
  })

  it('a search without a match does not say there are no inquiries', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ items: [], total: 0, matched: 0 }))
    const host = await mount(h(SalesInquiriesDesktop, { locale: 'en', escalationHref: '/e', escalationLabel: 'E', liveEnabled: true, autoLoad: true }))
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'zzz')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('[data-inbox-search] button[type="submit"]')
    expect(host.textContent).toContain('No inquiries match this search')
    expect(host.textContent).not.toContain('No inquiries yet')
  })

  it('the inquiry page names the assignee and shows no raw draft status', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        inquiry: {
          id: ID,
          buyerName: 'B',
          status: 'IN_PROGRESS',
          assigneeId: 'u',
          assigneeName: 'Wang Fang',
          message: 'hi',
          receivedAtIso: '2026-12-15T09:00:00.000Z',
          channel: 'FORM',
          piiRedacted: false,
        },
        draft: { id: 'd', status: 'SENT', language: 'en', subject: 's', body: 'b', pendingFields: [] },
        thread: [],
        outboundMessages: [],
      }),
    )
    const host = await mount(h(MobileInquiryDetail, { inquiryId: ID, locale: 'zh-CN' }))
    expect(host.textContent).toContain('Wang Fang')
    expect(host.textContent).not.toMatch(/SENT|DRAFT/)
  })
})
